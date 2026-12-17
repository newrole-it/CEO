import "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { PrismaClient } from "@prisma/client"
import { pgAdapter } from "../db/client"
import { assertOfferReadLimit } from "../src/server/auth/magic-link"
import { createCv } from "../src/server/cv/service"
import { CV_TAILOR } from "../src/server/queue/enqueue"
import { TaskDeferred } from "../src/server/queue/handlers"
import { workOnce } from "../src/server/queue/worker"
import {
  enqueueCvTailor,
  registerCvTailor,
  runCvTailor,
  tailorTaskState,
} from "../src/server/apply-list/tailor-task"
import type { LlmClient } from "@newrole/llm/common"
import type { HttpClient } from "../src/server/security/safe-fetch"
import { syntheticCv } from "@newrole/cv-core/fixtures"

/** The CV_TAILOR task (src/server/apply-list/tailor-task.ts): one CV per offer, steps on the task row. */

const db = new PrismaClient({ adapter: pgAdapter() })
const stamp = `altail-${Date.now()}`
const taskIds: string[] = []
const limitKeys: string[] = []

after(async () => {
  await db.backgroundTask.deleteMany({ where: { id: { in: taskIds } } })
  await db.user.deleteMany({ where: { email: { contains: stamp } } })
  await db.job.deleteMany({ where: { originalUrl: { contains: stamp } } })
  await db.company.deleteMany({ where: { normalizedName: { contains: stamp } } })
  await db.authRateLimit.deleteMany({ where: { key: { in: limitKeys } } })
  await db.$disconnect()
})

let counter = 0

async function makeUser() {
  counter += 1
  return db.user.create({ data: { email: `u${counter}-${stamp}@example.com`, role: "USER" } })
}

async function makeJob(host = "example.com/jobs") {
  counter += 1
  const key = `${stamp}-${counter}`
  const company = await db.company.create({
    data: { name: `Acme ${key}`, normalizedName: `acme-${key}` },
  })
  const url = host.startsWith("justjoin")
    ? `https://justjoin.it/job-offer/${key}`
    : `https://${host}/${key}`
  return db.job.create({
    data: {
      companyId: company.id,
      sourceType: "LEVER",
      title: "Staff Engineer",
      normalizedTitle: "staff engineer",
      summary: "",
      descriptionText: "Szukamy osoby, która zna się na platformach. Wymagamy Go.",
      originalUrl: url,
      canonicalUrl: url,
      contentHash: `hash-${key}`,
      identityKey: `job-${key}`,
      fingerprint: `fp-${key}`,
    },
  })
}

const tailorReply = {
  headline: "Platform Engineering Lead",
  sections: [{ id: "profile", body: "Buduję platformy dla dużych zespołów." }],
  changes: ["Ustawiłem profil pod platformy."],
  gaps: ["Go"],
}

function fakeLlm(reply: unknown): LlmClient & { calls: number } {
  const llm = {
    model: "fake",
    calls: 0,
    async completeJson(args: Parameters<LlmClient["completeJson"]>[0]) {
      llm.calls += 1
      return { data: args.schema.parse(reply), tokenInput: 0, tokenOutput: 0, cached: false }
    },
    async completeText() {
      return null
    },
  }
  return llm as LlmClient & { calls: number }
}

test("enqueue twice reuses the task", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const first = await enqueueCvTailor({ userId: user.id, jobId: job.id, locale: "pl" })
  taskIds.push(first.taskId)
  const second = await enqueueCvTailor({ userId: user.id, jobId: job.id, locale: "pl" })
  assert.equal(first.reused, false)
  assert.equal(second.reused, true)
  assert.equal(second.taskId, first.taskId)
  const rows = await db.backgroundTask.count({
    where: { type: CV_TAILOR, payload: { path: ["jobId"], equals: job.id } },
  })
  assert.equal(rows, 1)
  assert.equal(
    (await db.backgroundTask.findUniqueOrThrow({ where: { id: first.taskId } })).maxAttempts,
    2
  )
  assert.equal((await tailorTaskState(user.id, job.id))?.state, "waiting")
})

test("runs and writes one CV, and does nothing when it exists", async () => {
  const user = await makeUser()
  const job = await makeJob()
  await createCv({ userId: user.id, from: "content", content: syntheticCv(2), title: "Główne" })
  const llm = fakeLlm(tailorReply)
  const payload = { userId: user.id, jobId: job.id, locale: "pl" }
  await runCvTailor(payload, { llm })
  assert.equal(await db.cvDocument.count({ where: { userId: user.id, jobId: job.id } }), 1)
  const calls = llm.calls
  assert.ok(calls > 0)
  await runCvTailor(payload, { llm })
  assert.equal(await db.cvDocument.count({ where: { userId: user.id, jobId: job.id } }), 1)
  assert.equal(llm.calls, calls)
})

test("steps are written to the task row when run through workOnce", async () => {
  const user = await makeUser()
  const job = await makeJob()
  await createCv({ userId: user.id, from: "content", content: syntheticCv(2), title: "Główne" })
  registerCvTailor({ llm: fakeLlm(tailorReply) })
  const { taskId } = await enqueueCvTailor({ userId: user.id, jobId: job.id, locale: "pl" })
  taskIds.push(taskId)
  // ours first in the queue
  await db.backgroundTask.update({ where: { id: taskId }, data: { runAt: new Date(1_000_000) } })
  assert.equal(await workOnce(undefined, {}, [CV_TAILOR]), true)
  const row = await db.backgroundTask.findUniqueOrThrow({ where: { id: taskId } })
  assert.equal(row.status, "SUCCEEDED")
  const steps = (row.payload as { steps?: unknown[] }).steps
  assert.ok(Array.isArray(steps) && steps.length >= 1)
  assert.equal(await db.cvDocument.count({ where: { userId: user.id, jobId: job.id } }), 1)
  assert.equal(await tailorTaskState(user.id, job.id), null)
})

test("defers when the read cap is spent", async () => {
  const user = await makeUser()
  const job = await makeJob("justjoin.it")
  await createCv({ userId: user.id, from: "content", content: syntheticCv(2), title: "Główne" })
  limitKeys.push(`offer-read:${user.id}`)
  for (let i = 0; i < 60; i++) await assertOfferReadLimit(user.id)
  const before = Date.now()
  await assert.rejects(
    runCvTailor({ userId: user.id, jobId: job.id, locale: "pl" }, { llm: fakeLlm(tailorReply) }),
    (error) => {
      assert.ok(error instanceof TaskDeferred)
      const wait = error.until.getTime() - before
      assert.ok(Math.abs(wait - 3_600_000) < 5_000, `wait ${wait}`)
      return true
    }
  )
})

test("failure keeps the code", async () => {
  const user = await makeUser()
  const job = await makeJob()
  // no CV and no profile to start from
  await assert.rejects(
    runCvTailor({ userId: user.id, jobId: job.id, locale: "pl" }, { llm: fakeLlm(tailorReply) }),
    (error) => error instanceof Error && error.message === "no-base"
  )
  registerCvTailor({ llm: fakeLlm(tailorReply) })
  const { taskId } = await enqueueCvTailor({ userId: user.id, jobId: job.id, locale: "pl" })
  taskIds.push(taskId)
  await db.backgroundTask.update({
    where: { id: taskId },
    data: { runAt: new Date(2_000_000), maxAttempts: 1 },
  })
  await workOnce(undefined, {}, [CV_TAILOR])
  const state = await tailorTaskState(user.id, job.id)
  assert.equal(state?.state, "failed")
  assert.equal(state?.error, "no-base")
})

test("a run on the task row starts with no steps of an earlier try", async () => {
  const user = await makeUser()
  const job = await makeJob()
  await createCv({ userId: user.id, from: "content", content: syntheticCv(2), title: "Główne" })
  const { taskId } = await enqueueCvTailor({ userId: user.id, jobId: job.id, locale: "pl" })
  taskIds.push(taskId)
  const old = { id: "old-step", label: "old", state: "done" }
  await db.backgroundTask.update({
    where: { id: taskId },
    data: {
      payload: { userId: user.id, jobId: job.id, locale: "pl", steps: [old] },
    },
  })
  const row = await db.backgroundTask.findUniqueOrThrow({ where: { id: taskId } })
  await runCvTailor(row.payload, { llm: fakeLlm(tailorReply), taskId })
  const steps = (
    (await db.backgroundTask.findUniqueOrThrow({ where: { id: taskId } })).payload as {
      steps?: { id: string }[]
    }
  ).steps
  assert.ok(Array.isArray(steps) && steps.length >= 1)
  assert.ok(!steps.some((step) => step.id === "old-step"))
})

test("a LinkedIn offer without the person's text is never read by the task", async () => {
  const user = await makeUser()
  const job = await makeJob("www.linkedin.com/jobs/view")
  await assert.rejects(
    runCvTailor({ userId: user.id, jobId: job.id, locale: "pl" }, { llm: fakeLlm(tailorReply) }),
    { message: "needs-text" }
  )
  await db.userOffer.create({
    data: {
      userId: user.id,
      jobId: job.id,
      text: "Pasted text. ".repeat(30),
      textOrigin: "pasted",
    },
  })
  await assert.rejects(
    runCvTailor({ userId: user.id, jobId: job.id, locale: "pl" }, { llm: fakeLlm(tailorReply) }),
    (error: Error) => error.message !== "needs-text"
  )
})

test("a board offer whose page refuses the app waits for its text, and is not written blind", async () => {
  const user = await makeUser()
  const job = await makeJob("justjoin.it")
  await db.job.update({ where: { id: job.id }, data: { descriptionText: "" } })
  await createCv({ userId: user.id, from: "content", content: syntheticCv(2), title: "Główne" })
  limitKeys.push(`offer-read:${user.id}`)
  // what theprotocol.it answered on 2026-12-10: 403 to the robots file and to the page
  const refused = { status: 403, url: "", body: "", headers: {} }
  const http = { get: async () => refused, post: async () => refused } as unknown as HttpClient
  const llm = fakeLlm(tailorReply)
  const payload = { userId: user.id, jobId: job.id, locale: "pl" }
  await assert.rejects(runCvTailor(payload, { llm, http }), { message: "needs-text" })
  assert.equal(llm.calls, 0)
  assert.equal(await db.cvDocument.count({ where: { userId: user.id, jobId: job.id } }), 0)

  // the text of the page the person opened, sent by the extension
  await db.userOffer.create({
    data: {
      userId: user.id,
      jobId: job.id,
      text: "Szukamy osoby do platformy. Wymagamy Go. ".repeat(10),
      textOrigin: "pasted",
    },
  })
  await runCvTailor(payload, { llm, http })
  assert.equal(await db.cvDocument.count({ where: { userId: user.id, jobId: job.id } }), 1)
})

test("two enqueues at once make one task", async () => {
  const user = await makeUser()
  const job = await makeJob()
  const input = { userId: user.id, jobId: job.id, locale: "pl" as const }
  const [one, two] = await Promise.all([enqueueCvTailor(input), enqueueCvTailor(input)])
  taskIds.push(one.taskId, two.taskId)
  assert.equal(one.taskId, two.taskId)
  assert.equal(
    await db.backgroundTask.count({
      where: { type: CV_TAILOR, payload: { path: ["jobId"], equals: job.id } },
    }),
    1
  )
})
