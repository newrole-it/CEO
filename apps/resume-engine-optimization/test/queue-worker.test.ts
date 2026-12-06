import "./only-test-db"
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { PrismaClient } from "@prisma/client"
import { pgAdapter } from "../db/client"
import { CV_TAILOR, SHEET_SYNC } from "../src/server/queue/enqueue"
import { TaskDeferred, registerTaskHandler } from "../src/server/queue/handlers"
import {
  claimTask,
  recoverStaleTasks,
  workOnce,
  workerLoop,
  workerStopper,
} from "../src/server/queue/worker"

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
  // the oldest of its type, so no other test's CV_TAILOR row is claimed (and reset) instead
  await db.backgroundTask.update({ where: { id: tailor.id }, data: { runAt: new Date(1_000) } })
  const claimed = await claimTask([CV_TAILOR])
  assert.ok(claimed)
  assert.equal(claimed.id, tailor.id)
  assert.equal(claimed.type, CV_TAILOR)
  assert.equal(claimed.status, "RUNNING")
  const sheetNow = await db.backgroundTask.findUnique({ where: { id: sheet.id } })
  assert.equal(sheetNow?.status, "PENDING")
  // settle our rows so they cannot be picked by later tests
  await db.backgroundTask.update({ where: { id: tailor.id }, data: { status: "DEAD" } })
  await db.backgroundTask.update({ where: { id: sheet.id }, data: { status: "DEAD" } })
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

async function runningSince(type: string, minutesAgo: number, attempts: number) {
  const task = await makeTask(type, { maxAttempts: 2 })
  await db.backgroundTask.update({
    where: { id: task.id },
    data: {
      status: "RUNNING",
      attempts,
      lockedBy: "worker-gone",
      lockedAt: new Date(Date.now() - minutesAgo * 60_000),
    },
  })
  return task
}

test("a CV_TAILOR task left running by a restart is back in minutes, without spending a try", async () => {
  const fresh = await runningSince(CV_TAILOR, 1, 1)
  const stale = await runningSince(CV_TAILOR, 3, 1)
  await recoverStaleTasks()
  const freshNow = await db.backgroundTask.findUniqueOrThrow({ where: { id: fresh.id } })
  assert.equal(freshNow.status, "RUNNING", "a task with a recent heartbeat is still running")
  const staleNow = await db.backgroundTask.findUniqueOrThrow({ where: { id: stale.id } })
  assert.equal(staleNow.status, "PENDING")
  assert.equal(staleNow.attempts, 0, "the interrupted try is given back")
  assert.equal(staleNow.lockedBy, null)

  // a second restart: still not dead
  await db.backgroundTask.update({
    where: { id: stale.id },
    data: {
      status: "RUNNING",
      attempts: 2,
      lockedBy: "worker-gone",
      lockedAt: new Date(Date.now() - 3 * 60_000),
    },
  })
  await recoverStaleTasks()
  const again = await db.backgroundTask.findUniqueOrThrow({ where: { id: stale.id } })
  assert.equal(again.status, "PENDING")
  assert.equal(again.attempts, 1)
  for (const id of [fresh.id, stale.id]) {
    await db.backgroundTask.update({ where: { id }, data: { status: "DEAD" } })
  }
})

test("other task types keep the 20-minute cutoff and count the try", async () => {
  const recent = await runningSince(SHEET_SYNC, 3, 1)
  const old = await runningSince(SHEET_SYNC, 25, 1)
  const spent = await runningSince(SHEET_SYNC, 25, 2)
  await recoverStaleTasks()
  const recentNow = await db.backgroundTask.findUniqueOrThrow({ where: { id: recent.id } })
  assert.equal(recentNow.status, "RUNNING")
  const oldNow = await db.backgroundTask.findUniqueOrThrow({ where: { id: old.id } })
  assert.equal(oldNow.status, "PENDING")
  assert.equal(oldNow.attempts, 1)
  const spentNow = await db.backgroundTask.findUniqueOrThrow({ where: { id: spent.id } })
  assert.equal(spentNow.status, "DEAD")
  assert.equal(spentNow.lastError, "Timed out")
  for (const id of [recent.id, old.id]) {
    await db.backgroundTask.update({ where: { id }, data: { status: "DEAD" } })
  }
})

test("a loop of npm run worker that stops leaves another loop's running task alone", async () => {
  const type = `TEST_SLOW_${stamp}`
  let finish: () => void = () => undefined
  const started = new Promise<void>((resolve) => {
    registerTaskHandler(type, () => {
      resolve()
      return new Promise<void>((done) => {
        finish = done
      })
    })
  })
  const task = await makeTask(type)
  const running = workOnce(undefined, {}, [type])
  await started
  await workerLoop({ stopped: true }, [type], { requeueOnStop: false })
  const during = await db.backgroundTask.findUniqueOrThrow({ where: { id: task.id } })
  assert.equal(during.status, "RUNNING", "no other worker can claim it while it runs")
  finish()
  await running
  const done = await db.backgroundTask.findUniqueOrThrow({ where: { id: task.id } })
  assert.equal(done.status, "SUCCEEDED")
})

test("npm run worker: the first signal lets running work finish, the second requeues and exits", async () => {
  const signal = { stopped: false }
  const calls: string[] = []
  let now = 1_000_000
  const stop = workerStopper(signal, {
    requeue: async () => {
      calls.push("requeue")
    },
    exit: (code) => {
      calls.push(`exit ${code}`)
    },
    log: () => undefined,
    now: () => now,
  })
  await stop("SIGINT")
  assert.equal(signal.stopped, true)
  assert.deepEqual(calls, [], "nothing is put back while it still runs")
  now += 5_000
  await stop("SIGINT")
  assert.deepEqual(calls, ["requeue", "exit 130"])
})

test("npm run worker: one Ctrl+C that arrives twice (the terminal's and npm's) is one stop", async () => {
  const signal = { stopped: false }
  const calls: string[] = []
  let now = 1_000_000
  const stop = workerStopper(signal, {
    requeue: async () => {
      calls.push("requeue")
    },
    exit: (code) => {
      calls.push(`exit ${code}`)
    },
    log: () => undefined,
    now: () => now,
  })
  await stop("SIGINT")
  now += 50
  await stop("SIGINT")
  assert.equal(signal.stopped, true)
  assert.deepEqual(calls, [], "the copy of the first press is not a second press")
  now += 3_000
  await stop("SIGINT")
  assert.deepEqual(calls, ["requeue", "exit 130"])
})
