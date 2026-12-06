import "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { PrismaClient } from "@prisma/client"
import { pgAdapter } from "../db/client"
import { CV_TAILOR, SHEET_SYNC } from "../src/server/queue/enqueue"
import { TaskDeferred, registerTaskHandler } from "../src/server/queue/handlers"
import { claimTask, workOnce } from "../src/server/queue/worker"

/** The queue's typed loops, registered task handlers and deferral (src/server/queue/worker.ts). */

const db = new PrismaClient({ adapter: pgAdapter() })
const stamp = `qw-${Date.now()}`
const ids: string[] = []

after(async () => {
  await db.backgroundTask.deleteMany({ where: { id: { in: ids } } })
  await db.$disconnect()
})

async function makeTask(type: string, extra: { maxAttempts?: number } = {}) {
  const task = await db.backgroundTask.create({
    data: { type, payload: { stamp }, status: "PENDING", maxAttempts: extra.maxAttempts ?? 3 },
  })
  ids.push(task.id)
  return task
}

test("claims only the given types", async () => {
  const sheet = await makeTask(SHEET_SYNC)
  const tailor = await makeTask(CV_TAILOR)
  const claimed = await claimTask([CV_TAILOR])
  assert.ok(claimed)
  // other rows of type CV_TAILOR may exist; ours must be claimable, the sheet one never
  assert.equal(claimed.type, CV_TAILOR)
  assert.equal(claimed.status, "RUNNING")
  const sheetNow = await db.backgroundTask.findUnique({ where: { id: sheet.id } })
  assert.equal(sheetNow?.status, "PENDING")
  // settle our rows so they cannot be picked by later tests
  await db.backgroundTask.update({ where: { id: tailor.id }, data: { status: "DEAD" } })
  await db.backgroundTask.update({ where: { id: sheet.id }, data: { status: "DEAD" } })
  if (claimed.id !== tailor.id)
    await db.backgroundTask.update({
      where: { id: claimed.id },
      data: { status: "PENDING", lockedAt: null, lockedBy: null, attempts: 0 },
    })
})

test("a registered handler runs and the task succeeds", async () => {
  const type = `TEST_OK_${stamp}`
  let seen: unknown = null
  registerTaskHandler(type, async (payload, task) => {
    seen = { payload, id: task.id }
  })
  const task = await makeTask(type)
  assert.equal(await workOnce(undefined, {}, [type]), true)
  const row = await db.backgroundTask.findUnique({ where: { id: task.id } })
  assert.equal(row?.status, "SUCCEEDED")
  assert.deepEqual(seen, { payload: { stamp }, id: task.id })
})

test("TaskDeferred puts the task back without spending a try", async () => {
  const type = `TEST_DEFER_${stamp}`
  const until = new Date(Date.now() + 3_600_000)
  registerTaskHandler(type, async () => {
    throw new TaskDeferred(until)
  })
  const task = await makeTask(type)
  await workOnce(undefined, {}, [type])
  const row = await db.backgroundTask.findUnique({ where: { id: task.id } })
  assert.equal(row?.status, "PENDING")
  assert.equal(row?.attempts, 0)
  assert.equal(row?.runAt.getTime(), until.getTime())
  assert.equal(row?.lastError, "deferred")
  assert.equal(row?.lockedBy, null)
})

test("a failing handler records the error", async () => {
  const type = `TEST_FAIL_${stamp}`
  registerTaskHandler(type, async () => {
    throw new Error("llm-failed")
  })
  const task = await makeTask(type, { maxAttempts: 1 })
  await workOnce(undefined, {}, [type])
  const row = await db.backgroundTask.findUnique({ where: { id: task.id } })
  assert.equal(row?.status, "DEAD")
  assert.equal(row?.lastError, "llm-failed")
})
