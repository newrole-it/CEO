import { describe, expect, test } from "vitest"
import type { SearchFilters } from "src/shared/offer-search"
import { createLabClient, jobSearchConfig, LabError, requesterId } from "./client"

const config = { url: "http://lab.test:43124", token: "tok" }
const requester = "a".repeat(32)

const filters: SearchFilters = {
  roles: ["Designer"],
  level: null,
  skills: [],
  excluded: [],
  places: [],
  country: null,
  relocation: false,
  workMode: "any",
  minPay: { amount: null, currency: null, period: "month", contract: null },
  contracts: [],
  industries: [],
  industryMode: "prefer",
  languages: [],
  freshnessDays: 14,
}

// As the lab sends a match (apps/jobs-lab/src/server/search-api.ts LabMatch): a score of 0–100
// (the engine's, at or above its relevance floor of 40), the engine's band, and fit lines of kind
// "ok" or "warn" (job-index profile/explain.ts FitLine)
const match = {
  url: "https://jobs.lever.co/acme/designer-1",
  title: "Designer",
  company: "Acme",
  viaIntermediary: false,
  location: null,
  workMode: "remote",
  countries: ["PL"],
  seniority: null,
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  payListed: false,
  publishedAt: null,
  firstSeenAt: "2026-11-01T00:00:00.000Z",
  jobStatus: "ACTIVE",
  score: 82,
  band: "strong",
  reason: "Designer, remote",
  lines: [
    { kind: "ok", text: "Figma" },
    { kind: "warn", text: "Senior, not mid" },
  ],
}

type Call = { url: string; init: RequestInit }
function fake(respond: () => Response | Promise<Response>) {
  const calls: Call[] = []
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return respond()
  }) as typeof fetch
  return { calls, impl }
}
const json = (body: unknown, status = 200) => Response.json(body, { status })

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(LabError)
    return (error as LabError).code
  }
  throw new Error("did not throw")
}

describe("jobSearchConfig", () => {
  test("null when either variable is missing or empty", () => {
    expect(jobSearchConfig({})).toBeNull()
    expect(jobSearchConfig({ JOB_SEARCH_URL: "http://x" })).toBeNull()
    expect(jobSearchConfig({ JOB_SEARCH_TOKEN: "t" })).toBeNull()
    expect(jobSearchConfig({ JOB_SEARCH_URL: "", JOB_SEARCH_TOKEN: "t" })).toBeNull()
  })
  test("both set", () => {
    expect(jobSearchConfig({ JOB_SEARCH_URL: "http://x/", JOB_SEARCH_TOKEN: "t" })).toEqual({
      url: "http://x",
      token: "t",
    })
  })
})

describe("requesterId", () => {
  test("32 hex chars, stable, differs by user and secret, fits the lab's pattern", () => {
    const id = requesterId(7, "secret")
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(id).toMatch(/^[A-Za-z0-9_-]{16,128}$/)
    expect(requesterId(7, "secret")).toBe(id)
    expect(requesterId(8, "secret")).not.toBe(id)
    expect(requesterId(7, "other")).not.toBe(id)
  })
})

describe("createLabClient", () => {
  test("start posts the body with the bearer token and a timeout signal", async () => {
    const f = fake(() => json({ runId: "r1", started: true }))
    const out = await createLabClient(config, f.impl).start(requester, "pl", filters)
    expect(out).toEqual({ runId: "r1", started: true })
    const call = f.calls[0]
    expect(call.url).toBe("http://lab.test:43124/api/search")
    expect(call.init.method).toBe("POST")
    expect(new Headers(call.init.headers).get("authorization")).toBe("Bearer tok")
    expect(JSON.parse(String(call.init.body))).toEqual({ requester, locale: "pl", filters })
    expect(call.init.signal).toBeInstanceOf(AbortSignal)
  })

  test("read parses a valid run", async () => {
    const run = { status: "running", phase: "index", progress: 40, matches: [match] }
    const f = fake(() => json(run))
    const out = await createLabClient(config, f.impl).read(requester, "r 1")
    expect(out).toEqual(run)
    expect(f.calls[0].url).toBe(`http://lab.test:43124/api/search/r%201?requester=${requester}`)
    expect(f.calls[0].init.method ?? "GET").toBe("GET")
  })

  describe("browse", () => {
    const reply = {
      country: "PL",
      expansion: "example",
      total: 1,
      matches: [{ ...match, id: "o1", remoteRegions: ["EU"] }],
    }

    test("browse posts filters and locale only", async () => {
      const f = fake(() => json(reply))
      await createLabClient(config, f.impl).browse("pl", filters)
      const call = f.calls[0]
      expect(call.url).toBe("http://lab.test:43124/api/browse")
      expect(call.init.method).toBe("POST")
      expect(new Headers(call.init.headers).get("authorization")).toBe("Bearer tok")
      const body = JSON.parse(String(call.init.body))
      expect(Object.keys(body).sort()).toEqual(["filters", "locale"])
      expect(body).toEqual({ locale: "pl", filters })
      expect(call.init.signal).toBeInstanceOf(AbortSignal)
    })

    test("browse parses the reply", async () => {
      const out = await createLabClient(config, fake(() => json(reply)).impl).browse("en", filters)
      expect(out).toEqual(reply)
    })

    test("browse rejects a javascript: url", async () => {
      const bad = { ...reply, matches: [{ ...reply.matches[0], url: "javascript:alert(1)" }] }
      const c = createLabClient(config, fake(() => json(bad)).impl)
      expect(await codeOf(c.browse("pl", filters))).toBe("lab-bad-reply")
    })

    test("401 is lab-auth", async () => {
      const c = createLabClient(config, fake(() => json({}, 401)).impl)
      expect(await codeOf(c.browse("pl", filters))).toBe("lab-auth")
    })
  })

  test("a match whose url is not an http(s) URL of at most 2048 characters is lab-bad-reply", async () => {
    const run = (url: unknown) => ({
      status: "succeeded",
      phase: "done",
      progress: 100,
      matches: [{ ...match, url }],
    })
    for (const url of [
      "javascript:alert(1)",
      "ftp://example.com/job",
      "data:text/html,<p>job</p>",
      "/jobs/1",
      "not a url",
      `https://example.com/${"a".repeat(2048)}`,
    ]) {
      const c = createLabClient(config, fake(() => json(run(url))).impl)
      expect(await codeOf(c.read(requester, "r")), url.slice(0, 40)).toBe("lab-bad-reply")
    }
    for (const url of ["http://example.com/job", "https://example.com/job?id=1"]) {
      const c = createLabClient(config, fake(() => json(run(url))).impl)
      expect((await c.read(requester, "r")).matches[0].url).toBe(url)
    }
  })

  test("a run shaped exactly as the lab's readSearch gives it parses", async () => {
    // A literal copied from apps/jobs-lab/test/search-api.test.ts ("a succeeded run returns its
    // matches best first, with lines"), with its stamp and dates filled in: not an import, the two
    // apps share no code
    const labReply = {
      status: "succeeded",
      phase: "done",
      progress: 100,
      matches: [
        {
          url: "https://jobs.lever.co/acme/api1795808682956-2",
          title: "Director of Engineering",
          company: "Acme api1795808682956",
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
          firstSeenAt: "2026-11-24T12:00:00.000Z",
          jobStatus: "POSSIBLY_CLOSED",
          score: 91,
          band: "strong",
          reason: "Reason 91",
          lines: [
            { kind: "ok", text: "Kafka, Kubernetes" },
            { kind: "warn", text: "Director, not Head" },
          ],
        },
        {
          url: "https://jobs.lever.co/acme/api1795808682956-3",
          title: "VP Engineering",
          company: "Acme api1795808682956",
          viaIntermediary: false,
          location: "Warszawa, Polska",
          workMode: "hybrid",
          countries: ["PL"],
          seniority: null,
          salaryMin: 25000,
          salaryMax: 30000,
          salaryCurrency: "PLN",
          payListed: false,
          publishedAt: "2026-11-25T12:00:00.000Z",
          firstSeenAt: "2026-11-26T12:00:00.000Z",
          jobStatus: "ACTIVE",
          score: 64,
          band: "good",
          reason: "Reason 64",
          lines: [],
        },
      ],
    }
    const c = createLabClient(config, fake(() => json(labReply)).impl)
    expect(await c.read(requester, "r")).toEqual(labReply)
  })

  test("status parses", async () => {
    const body = {
      activeOffers: 1,
      possiblyClosed: 2,
      companies: 3,
      boardsIndexed: 4,
      boardsInCatalog: 5,
      lastCrawlAt: null,
    }
    expect(await createLabClient(config, fake(() => json(body)).impl).status()).toEqual(body)
  })

  test("erase sends DELETE and accepts 204", async () => {
    const f = fake(() => new Response(null, { status: 204 }))
    await createLabClient(config, f.impl).erase(requester)
    expect(f.calls[0].url).toBe(`http://lab.test:43124/api/requester/${requester}`)
    expect(f.calls[0].init.method).toBe("DELETE")
  })

  test("401 is lab-auth", async () => {
    const c = createLabClient(config, fake(() => json({ error: "unauthorized" }, 401)).impl)
    expect(await codeOf(c.status())).toBe("lab-auth")
  })

  test("a connection error or timeout is lab-unreachable", async () => {
    const down = createLabClient(
      config,
      fake(() => Promise.reject(new TypeError("fetch failed"))).impl
    )
    expect(await codeOf(down.status())).toBe("lab-unreachable")
    const slow = createLabClient(
      config,
      fake(() => Promise.reject(new DOMException("timed out", "TimeoutError"))).impl
    )
    expect(await codeOf(slow.erase(requester))).toBe("lab-unreachable")
  })

  test("HTML or an invalid shape is lab-bad-reply", async () => {
    const html = createLabClient(config, fake(() => new Response("<html>", { status: 200 })).impl)
    expect(await codeOf(html.read(requester, "r"))).toBe("lab-bad-reply")
    const shape = createLabClient(config, fake(() => json({ status: "weird" })).impl)
    expect(await codeOf(shape.read(requester, "r"))).toBe("lab-bad-reply")
    const start = createLabClient(config, fake(() => json({ runId: 5 })).impl)
    expect(await codeOf(start.start(requester, "pl", filters))).toBe("lab-bad-reply")
  })

  test("5xx and an unexpected 4xx are lab-failed; the lab's 404 is lab-failed except on read", async () => {
    const five = createLabClient(config, fake(() => json({ code: "x" }, 500)).impl)
    expect(await codeOf(five.status())).toBe("lab-failed")
    const bad = createLabClient(config, fake(() => json({ code: "bad-request" }, 400)).impl)
    expect(await codeOf(bad.start(requester, "pl", filters))).toBe("lab-failed")
    const off = createLabClient(config, fake(() => new Response(null, { status: 404 })).impl)
    expect(await codeOf(off.status())).toBe("lab-failed")
  })

  test("404 on read is lab-not-found", async () => {
    const c = createLabClient(config, fake(() => json({ code: "not-found" }, 404)).impl)
    expect(await codeOf(c.read(requester, "gone"))).toBe("lab-not-found")
  })
})
