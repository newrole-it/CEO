import "./only-test-db"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { after, test } from "node:test"
import { PrismaClient } from "@prisma/client"
import { pgAdapter } from "../db/client"
import { LabError, requesterId } from "../src/server/job-search/client"
import { eraseAccount, eraseProfile, labEraser, type LabEraser } from "../src/server/privacy/erase"
import { exportAccount } from "../src/server/privacy/export"
import { LAB_ERASE, LAB_ERASE_ATTEMPTS, SHEET_SYNC } from "../src/server/queue/enqueue"
import { retryDelayMs, workOnce } from "../src/server/queue/worker"

const db = new PrismaClient({ adapter: pgAdapter() })
const began = new Date()
const stamp = `privacy-${began.getTime()}`
const phrase = `Head of Privacy ${stamp}`

const LAB_SECRET = `lab-secret-${stamp}`
/** A fake lab's erase: the requester ids it was asked to erase, or a throw from `fail` */
function fakeLab(fail?: () => Error): LabEraser & { erased: string[] } {
  const lab = {
    erased: [] as string[],
    requester: (userId: number) => requesterId(userId, LAB_SECRET),
    async erase(requester: string) {
      if (fail) throw fail()
      lab.erased.push(requester)
    },
  }
  return lab
}
const labTasks = (requester: string) =>
  db.backgroundTask.findMany({
    where: { type: LAB_ERASE, payload: { path: ["requester"], equals: requester } },
  })

async function cleanup() {
  await db.backgroundTask.deleteMany({ where: { lastError: { contains: phrase } } })
  await db.backgroundTask.deleteMany({
    where: { type: LAB_ERASE, createdAt: { gte: began } },
  })
  await db.user.deleteMany({ where: { email: { contains: stamp } } })
  await db.auditEvent.deleteMany({ where: { action: `PRIVACY_${stamp}` } })
  await db.llmCache.deleteMany({ where: { cacheKey: { contains: stamp } } })
  await db.company.deleteMany({ where: { normalizedName: `privacy-co-${stamp}` } })
  await db.authRateLimit.deleteMany({ where: { key: { contains: stamp } } })
  await db.loginLink.deleteMany({ where: { email: { contains: stamp } } })
}

after(async () => {
  await cleanup()
  await db.$disconnect()
})

test("profile deletion and account deletion remove personal data", async () => {
  const email = `person-${stamp}@example.com`
  const user = await db.user.create({
    data: {
      email,
      name: "Privacy Person",
      role: "USER",
      hashedPassword: `hashed-secret-${stamp}`,
      linkedinSub: `li-${stamp}`,
      imageUrl: `https://example.com/${stamp}.jpg`,
    },
  })
  const other = await db.user.create({
    data: { email: `other-${stamp}@example.com`, role: "USER" },
  })
  await db.candidateProfile.create({
    data: {
      userId: user.id,
      headline: `Headline ${stamp}`,
      currentTitle: "Engineer",
      linkedinDocument: { blocks: [{ id: "about", parts: [{ field: "text", text: phrase }] }] },
    },
  })
  await db.profileAuditRun.create({
    data: {
      userId: user.id,
      score: 40,
      summary: `Audit mentions ${phrase}`,
      topChanges: [],
      annotations: [],
      demand: [],
      documentHash: `doc-${stamp}`,
    },
  })
  const search = await db.savedSearch.create({
    data: {
      userId: user.id,
      name: phrase,
      phrase,
      locationHint: "Poland",
      targetTitles: [],
      includedKeywords: [],
      excludedKeywords: [],
      seniority: [],
    },
  })
  const run = await db.searchRun.create({
    data: { savedSearchId: search.id, status: "SUCCEEDED", message: phrase },
  })
  const company = await db.company.create({
    data: { name: `Privacy Co ${stamp}`, normalizedName: `privacy-co-${stamp}` },
  })
  const job = await db.job.create({
    data: {
      companyId: company.id,
      sourceType: "LEVER",
      title: "Engineer",
      normalizedTitle: "engineer",
      summary: "A public posting",
      descriptionText: "A public posting",
      originalUrl: `https://example.com/jobs/${stamp}`,
      canonicalUrl: `https://example.com/jobs/${stamp}`,
      contentHash: `hash-${stamp}`,
      identityKey: `job-${stamp}`,
      fingerprint: `fp-${stamp}`,
    },
  })
  await db.jobMatch.create({
    data: {
      jobId: job.id,
      savedSearchId: search.id,
      searchRunId: run.id,
      score: 70,
      scoreBreakdown: {},
      reason: `Because ${phrase}`,
      interestedAt: new Date(),
    },
  })
  await db.searchLog.create({
    data: { searchRunId: run.id, message: `Expanded “${phrase}” with a checked example.` },
  })
  await db.discoveryRun.create({
    data: { searchRunId: run.id, query: `site:jobs.lever.co ${phrase}`, status: "SUCCEEDED" },
  })
  await db.backgroundTask.create({
    data: {
      type: "RUN_SEARCH",
      payload: { searchRunId: run.id },
      status: "PENDING",
      lastError: `failed while expanding ${phrase}`,
    },
  })
  await db.auditEvent.create({
    data: {
      userId: user.id,
      action: `PRIVACY_${stamp}`,
      metadata: { phrase, searchId: search.id },
    },
  })
  await db.session.create({
    data: {
      userId: user.id,
      handle: `handle-${stamp}`,
      hashedSessionToken: `session-secret-${stamp}`,
      publicData: JSON.stringify({ userId: user.id }),
    },
  })
  await db.token.create({
    data: {
      userId: user.id,
      hashedToken: `token-${stamp}`,
      type: "RESET_PASSWORD",
      expiresAt: new Date(Date.now() + 60_000),
      sentTo: email,
    },
  })
  await db.loginLink.create({
    data: {
      email,
      hashedToken: `link-${stamp}`,
      expiresAt: new Date(Date.now() + 60_000),
      requestIp: "203.0.113.10",
    },
  })
  await db.authRateLimit.create({
    data: { key: `email:${email}`, windowStart: new Date(), count: 1 },
  })
  await db.authRateLimit.create({
    data: { key: `search:${user.id}`, windowStart: new Date(), count: 1 },
  })
  await db.llmCache.create({
    data: {
      cacheKey: `cv-${stamp}`,
      purpose: "profile-audit",
      model: "test",
      response: { summary: phrase },
      userId: user.id,
    },
  })
  await db.llmCache.create({
    data: {
      cacheKey: `expand-${stamp}`,
      purpose: "query-expansion",
      model: "test",
      response: { text: phrase },
      userId: user.id,
    },
  })
  await db.llmCache.create({
    data: {
      cacheKey: `other-${stamp}`,
      purpose: "profile-audit",
      model: "test",
      response: { summary: "someone else" },
      userId: other.id,
    },
  })
  const otherSearch = await db.savedSearch.create({
    data: {
      userId: other.id,
      name: "Other role",
      phrase: "Other role",
      targetTitles: [],
      includedKeywords: [],
      excludedKeywords: [],
      seniority: [],
    },
  })

  const offerSearch = await db.offerSearch.create({
    data: {
      userId: user.id,
      filters: {},
      results: {
        create: {
          userId: user.id,
          url: `https://example.com/offer-${stamp}`,
          outcome: "ok",
          evaluation: { note: phrase },
        },
      },
    },
  })

  const exported = await exportAccount(user.id)
  const exportedJson = JSON.stringify(exported)
  assert.equal(exported?.profile?.headline, `Headline ${stamp}`)
  assert.equal(exported?.searches[0]?.phrase, phrase)
  assert.equal(exported?.searches[0]?.runs[0]?.matches[0]?.interestedAt != null, true)
  assert.equal(exported?.offerSearches[0]?.results[0]?.url, `https://example.com/offer-${stamp}`)
  assert.equal(exportedJson.includes(`hashed-secret-${stamp}`), false)
  assert.equal(exportedJson.includes(`session-secret-${stamp}`), false)
  assert.equal(exportedJson.includes(`link-${stamp}`), false)

  const lab = fakeLab()
  const requester = requesterId(user.id, LAB_SECRET)
  await eraseProfile(user.id, { lab })
  assert.deepEqual(lab.erased, [requester], "the lab's copy of the searches is erased too")
  assert.deepEqual(await labTasks(requester), [], "erased at once: nothing queued")
  assert.equal(await db.candidateProfile.count({ where: { userId: user.id } }), 0)
  assert.equal(await db.profileAuditRun.count({ where: { userId: user.id } }), 0)
  assert.equal(await db.offerSearch.count({ where: { userId: user.id } }), 0)
  assert.equal(await db.offerSearchResult.count({ where: { searchId: offerSearch.id } }), 0)
  assert.equal(await db.llmCache.count({ where: { cacheKey: `cv-${stamp}` } }), 0)
  assert.equal(await db.llmCache.count({ where: { cacheKey: `expand-${stamp}` } }), 1)
  assert.equal(await db.savedSearch.count({ where: { id: search.id } }), 1)
  assert.equal(await db.user.count({ where: { id: user.id } }), 1)

  await eraseAccount(user.id, { lab })
  assert.deepEqual(lab.erased, [requester, requester], "once more, after the account is gone")
  assert.equal(await db.user.count({ where: { id: user.id } }), 0)
  assert.equal(await db.savedSearch.count({ where: { id: search.id } }), 0)
  assert.equal(await db.jobMatch.count({ where: { savedSearchId: search.id } }), 0)
  assert.equal(await db.searchLog.count({ where: { message: { contains: phrase } } }), 0)
  assert.equal(await db.discoveryRun.count({ where: { query: { contains: phrase } } }), 0)
  assert.equal(await db.session.count({ where: { handle: `handle-${stamp}` } }), 0)
  assert.equal(await db.token.count({ where: { hashedToken: `token-${stamp}` } }), 0)
  assert.equal(await db.loginLink.count({ where: { email } }), 0)
  assert.equal(
    await db.authRateLimit.count({
      where: { key: { in: [`email:${email}`, `search:${user.id}`] } },
    }),
    0
  )
  assert.equal(
    await db.llmCache.count({ where: { cacheKey: { in: [`cv-${stamp}`, `expand-${stamp}`] } } }),
    0
  )
  const tasks = await db.backgroundTask.findMany({
    where: { lastError: { contains: phrase } },
  })
  assert.equal(tasks.length, 0)
  const event = await db.auditEvent.findFirst({ where: { action: `PRIVACY_${stamp}` } })
  assert.equal(event?.userId ?? null, null)
  assert.equal(event?.metadata ?? null, null)
  assert.equal(JSON.stringify(event).includes(phrase), false)

  assert.equal(await db.savedSearch.count({ where: { id: otherSearch.id } }), 1)
  assert.equal(await db.llmCache.count({ where: { cacheKey: `other-${stamp}` } }), 1)
  assert.equal(await db.user.count({ where: { id: other.id } }), 1)
  assert.equal(await db.job.count({ where: { id: job.id } }), 1)
})

/** Captures console.error while `body` runs. */
async function logged(body: () => Promise<unknown>): Promise<unknown[][]> {
  const errors: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => void errors.push(args)
  try {
    await body()
  } finally {
    console.error = original
  }
  return errors
}

test("a lab that cannot erase does not stop the erase: it is queued with the requester id only", async () => {
  const email = `lab-down-${stamp}@example.com`
  const user = await db.user.create({ data: { email, name: "Lab Down Person", role: "USER" } })
  await db.candidateProfile.create({ data: { userId: user.id, headline: `Headline ${stamp}` } })
  await db.offerSearch.create({ data: { userId: user.id, filters: {} } })
  const requester = requesterId(user.id, LAB_SECRET)
  const calls: string[] = []
  const lab = fakeLab(() => new LabError("lab-unreachable"))
  const erase = lab.erase
  lab.erase = async (id) => {
    calls.push(
      `${id}:${await db.offerSearch.count({ where: { userId: user.id } })}:${await db.user.count({ where: { id: user.id } })}`
    )
    return erase(id)
  }

  const profileErrors = await logged(() => eraseProfile(user.id, { lab }))
  assert.equal(await db.candidateProfile.count({ where: { userId: user.id } }), 0)
  assert.equal(await db.offerSearch.count({ where: { userId: user.id } }), 0)
  const accountErrors = await logged(() => eraseAccount(user.id, { lab }))
  assert.equal(await db.user.count({ where: { id: user.id } }), 0)

  // tried once inline, after the local erase: the searches (and then the account) are already gone
  assert.deepEqual(calls, [`${requester}:0:1`, `${requester}:0:0`])
  for (const errors of [profileErrors, accountErrors]) {
    assert.equal(errors.length, 1)
    const line = JSON.stringify(errors)
    assert.ok(line.includes("lab-unreachable"))
    assert.ok(!line.includes(email) && !line.includes("Lab Down Person"))
    assert.ok(!line.includes(String(user.id)), "not even the user id")
    assert.ok(!line.includes(requester) && !line.includes(LAB_SECRET))
  }

  // one task for both, which outlives the account row: the requester id is all it holds
  const tasks = await labTasks(requester)
  assert.equal(tasks.length, 1)
  const [task] = tasks
  assert.deepEqual(task.payload, { requester })
  assert.deepEqual(
    [task.status, task.maxAttempts, task.attempts],
    ["PENDING", LAB_ERASE_ATTEMPTS, 0]
  )
  assert.ok(!JSON.stringify(task).includes(LAB_SECRET))
})

test("the worker runs a queued lab erase against the lab, with backoff, and never logs the token or the user id", async () => {
  const user = await db.user.create({
    data: { email: `lab-queue-${stamp}@example.com`, role: "USER" },
  })
  const requester = requesterId(user.id, LAB_SECRET)
  await logged(() => eraseAccount(user.id, { lab: fakeLab(() => new LabError("lab-failed")) }))
  const [queued] = await labTasks(requester)
  assert.ok(queued)
  // first in line, ahead of anything else waiting in the test database
  await db.backgroundTask.update({ where: { id: queued.id }, data: { runAt: new Date(0) } })

  // the lab is still down: the task waits for its next try, the error kept as the lab's code
  const down = fakeLab(() => new LabError("lab-unreachable"))
  const before = Date.now()
  const downLogs = await logged(() =>
    workOnce(undefined, { labErase: (id) => down.erase(id) }).then(() => undefined)
  )
  const waiting = await db.backgroundTask.findUniqueOrThrow({ where: { id: queued.id } })
  assert.deepEqual(
    [waiting.status, waiting.attempts, waiting.lastError],
    ["PENDING", 1, "lab-unreachable"]
  )
  assert.ok(waiting.runAt.getTime() >= before + 2_000, "it waits before the next try")

  // the lab is back
  await db.backgroundTask.update({ where: { id: queued.id }, data: { runAt: new Date(0) } })
  const up = fakeLab()
  const upLogs = await logged(() =>
    workOnce(undefined, { labErase: (id) => up.erase(id) }).then(() => undefined)
  )
  assert.deepEqual(up.erased, [requester])
  const done = await db.backgroundTask.findUniqueOrThrow({ where: { id: queued.id } })
  assert.deepEqual([done.status, done.attempts, done.lastError], ["SUCCEEDED", 2, null])

  const traces = JSON.stringify([downLogs, upLogs, waiting, done])
  assert.ok(!traces.includes(LAB_SECRET), "never the token")
  assert.ok(!traces.includes(`"userId"`) && !traces.includes(`:${user.id},`), "never the user id")
})

test("with the switch off there is no lab erase; with it on, DELETE of the requester", async () => {
  assert.equal(labEraser(null), null)
  const asked: { url: string; method: string | undefined; auth: unknown }[] = []
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({
      url: String(url),
      method: init?.method,
      auth: (init?.headers as Record<string, string> | undefined)?.authorization,
    })
    return new Response(null, { status: 204 })
  }) as typeof fetch
  const lab = labEraser({ url: "http://lab.invalid", token: "secret-token" }, fakeFetch)
  assert.ok(lab)
  assert.equal(lab.requester(42), requesterId(42, "secret-token"))
  await lab.erase(lab.requester(42))
  assert.deepEqual(asked, [
    {
      url: `http://lab.invalid/api/requester/${requesterId(42, "secret-token")}`,
      method: "DELETE",
      auth: "Bearer secret-token",
    },
  ])
})

test("only-test-db turns the jobs lab's switch off, even when it was set before", () => {
  // a fresh process with the switch on, as the owner's shell may have it: only-test-db first,
  // as every flow test imports it, then the switch is read
  const script = [
    'import("./test/only-test-db.ts")',
    '.then(() => import("./src/server/job-search/client.ts"))',
    ".then((m) => console.log(JSON.stringify({ config: m.jobSearchConfig(), url: process.env.JOB_SEARCH_URL ?? null, token: process.env.JOB_SEARCH_TOKEN ?? null })))",
  ].join("")
  const child = spawnSync("npx", ["tsx", "-e", script], {
    cwd: `${__dirname}/..`,
    env: {
      ...process.env,
      JOB_SEARCH_URL: "http://lab.invalid",
      JOB_SEARCH_TOKEN: `real-token-${stamp}`,
    },
    encoding: "utf8",
  })
  assert.equal(child.status, 0, child.stderr)
  assert.deepEqual(JSON.parse(child.stdout.trim().split("\n").at(-1) ?? "{}"), {
    config: null,
    url: null,
    token: null,
  })
  // and in this process, which imported it first
  assert.equal(process.env.JOB_SEARCH_URL, undefined)
  assert.equal(process.env.JOB_SEARCH_TOKEN, undefined)
})

test("a LAB_ERASE retries for hours, backing off to 30 minutes; other tasks keep the minute cap", () => {
  assert.equal(LAB_ERASE_ATTEMPTS, 24)
  assert.equal(retryDelayMs(LAB_ERASE, 1), 4_000)
  assert.equal(retryDelayMs(LAB_ERASE, 5), 64_000)
  assert.equal(retryDelayMs(LAB_ERASE, 12), 30 * 60_000)
  assert.equal(retryDelayMs(LAB_ERASE, 23), 30 * 60_000)
  assert.equal(retryDelayMs(SHEET_SYNC, 1), 4_000)
  assert.equal(retryDelayMs(SHEET_SYNC, 12), 60_000)
  let total = 0
  for (let attempt = 1; attempt < LAB_ERASE_ATTEMPTS; attempt++)
    total += retryDelayMs(LAB_ERASE, attempt)
  assert.ok(total > 6 * 3_600_000 && total < 10 * 3_600_000, `about hours, got ${total} ms`)
})

test("a LAB_ERASE that goes DEAD logs one line: the task type and the error code only", async () => {
  const requester = `dead-${stamp}`
  const task = await db.backgroundTask.create({
    data: {
      type: LAB_ERASE,
      payload: { requester },
      status: "PENDING",
      maxAttempts: 1,
      runAt: new Date(0),
    },
  })
  const lab = fakeLab(() => new LabError("lab-unreachable"))
  const logs = await logged(() =>
    workOnce(undefined, { labErase: (id) => lab.erase(id) }).then(() => undefined)
  )
  const dead = await db.backgroundTask.findUniqueOrThrow({ where: { id: task.id } })
  assert.equal(dead.status, "DEAD")
  const lines = logs.map((args) => args.join(" "))
  assert.deepEqual(lines, ["Background task LAB_ERASE is dead: lab-unreachable"])
  assert.ok(!lines[0].includes(requester) && !lines[0].includes(LAB_SECRET))
})
