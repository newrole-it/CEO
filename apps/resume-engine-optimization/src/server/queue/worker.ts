import { Prisma } from "@prisma/client"
import db from "db"
import {
  APP_TASKS,
  CV_TAILOR,
  GMAIL_SYNC,
  LAB_ERASE,
  LAB_ERASE_MAX_DELAY_MS,
  MAIN_TASKS,
  SHEET_SYNC,
  TAILOR_SLOTS,
} from "src/server/queue/enqueue"
import { enqueueStaleSheetSyncs, syncSheet } from "src/server/applications/sheet"
import { maybeSyncCompanyAliases } from "src/server/companies/aliases"
import { eraseRequesterAtLab } from "src/server/privacy/erase"
import { registerCvTailor } from "src/server/apply-list/tailor-task"
import { TaskDeferred, handlerFor } from "src/server/queue/handlers"

export { TaskDeferred, registerTaskHandler } from "src/server/queue/handlers"
export type { TaskHandler } from "src/server/queue/handlers"

/**
 * newrole.it's background work: the Google Sheet mirror of the applications, the company names
 * the extension matches offers by, and the jobs lab erases that could not be done at once. It runs
 * inside the Next server (startInServer, called from src/instrumentation.ts), not in a process of
 * its own. It claims only APP_TASKS, and claims each task atomically, so a second server or an
 * offer index's worker (@newrole/job-index) can run on the same database without two of them
 * taking one task.
 */

const WORKER_ID = `worker-${process.pid}`
const STALE_MS = 20 * 60 * 1000
const HEARTBEAT_MS = 30_000
/**
 * A CV_TAILOR task beats every HEARTBEAT_MS while it runs; four missed beats mean its process is
 * gone (a restart), so it is put back after about 2 minutes, not 20.
 */
const TAILOR_STALE_MS = 4 * HEARTBEAT_MS

/** The tasks this process is running now: one per loop at most. */
const inFlight = new Set<string>()

function payloadField(payload: Prisma.JsonValue, key: string): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  return (payload as Record<string, unknown>)[key]
}

function payloadNumber(payload: Prisma.JsonValue, key: string): number | null {
  const value = payloadField(payload, key)
  return typeof value === "number" ? value : null
}

function payloadString(payload: Prisma.JsonValue, key: string): string | null {
  const value = payloadField(payload, key)
  return typeof value === "string" && value ? value : null
}

export type WorkerDeps = {
  /** A LAB_ERASE's erase at the jobs lab; eraseRequesterAtLab (the switch as it is now) by default */
  labErase?: (requester: string) => Promise<void>
}

/**
 * A CV_TAILOR cut off by a restart is not a try: the one claimTask took is given back, so restarts
 * never turn a run into a DEAD "Timed out". Other types keep counting it.
 */
function interruptedTry(task: { type: string; attempts: number }) {
  return task.type === CV_TAILOR && task.attempts > 0 ? { attempts: { decrement: 1 } } : {}
}

export async function recoverStaleTasks() {
  const now = Date.now()
  const others = APP_TASKS.filter((type) => type !== CV_TAILOR)
  const stale = await db.backgroundTask.findMany({
    where: {
      status: "RUNNING",
      OR: [
        { type: { in: others }, lockedAt: { lt: new Date(now - STALE_MS) } },
        { type: CV_TAILOR, lockedAt: { lt: new Date(now - TAILOR_STALE_MS) } },
      ],
    },
  })
  for (const task of stale) {
    const tailor = task.type === CV_TAILOR
    await db.backgroundTask.update({
      where: { id: task.id },
      data:
        !tailor && task.attempts >= task.maxAttempts
          ? { status: "DEAD", lastError: "Timed out", finishedAt: new Date() }
          : {
              status: "PENDING",
              lockedAt: null,
              lockedBy: null,
              runAt: new Date(),
              ...interruptedTry(task),
            },
    })
  }
}

export async function requeueInFlight() {
  for (const taskId of [...inFlight]) await requeueTask(taskId)
}

async function requeueTask(taskId: string) {
  const task = await db.backgroundTask.findUnique({ where: { id: taskId } })
  if (!task || task.status !== "RUNNING") return
  await db.backgroundTask.update({
    where: { id: task.id },
    data: {
      status: "PENDING",
      lockedAt: null,
      lockedBy: null,
      runAt: new Date(),
      ...interruptedTry(task),
    },
  })
}

/**
 * Under `npm run worker` one Ctrl+C reaches the worker twice, a few milliseconds apart: from the
 * terminal and relayed by npm (seen 2026-12-06; `tsx scripts/worker.ts` alone gets it once).
 */
const SAME_PRESS_MS = 1000

/**
 * The stop of `npm run worker` (scripts/worker.ts). The first signal stops claiming and lets the
 * tasks that run finish: putting one back while its model call goes on would let another worker
 * run the model for the same offer again. A second signal puts them back and exits at once.
 * A signal within SAME_PRESS_MS of the first counts as that same press.
 */
export function workerStopper(
  signal: { stopped: boolean },
  deps: {
    requeue?: () => Promise<void>
    exit?: (code: number) => void
    log?: (line: string) => void
    now?: () => number
  } = {}
) {
  const requeue = deps.requeue ?? requeueInFlight
  const exit = deps.exit ?? ((code: number) => process.exit(code))
  const log = deps.log ?? ((line: string) => console.error(line))
  const now = deps.now ?? Date.now
  let firstAt = 0
  return async (kind: NodeJS.Signals): Promise<void> => {
    if (!signal.stopped) {
      signal.stopped = true
      firstAt = now()
      log(`newrole.it worker stopping on ${kind}: running tasks finish first; again to stop now`)
      return
    }
    if (now() - firstAt < SAME_PRESS_MS) return
    log(`newrole.it worker stopping now on ${kind}: running tasks go back to the queue`)
    try {
      await requeue()
    } catch (error) {
      console.error("Could not requeue in-flight work", error)
    }
    exit(130)
  }
}

export async function claimTask(types: readonly string[]) {
  const candidate = await db.backgroundTask.findFirst({
    where: { status: "PENDING", type: { in: [...types] }, runAt: { lte: new Date() } },
    orderBy: { runAt: "asc" },
  })
  if (!candidate) return null
  const updated = await db.backgroundTask.updateMany({
    where: { id: candidate.id, status: "PENDING" },
    data: {
      status: "RUNNING",
      lockedAt: new Date(),
      lockedBy: WORKER_ID,
      attempts: { increment: 1 },
    },
  })
  if (updated.count !== 1) return null
  return db.backgroundTask.findUnique({ where: { id: candidate.id } })
}

/** The wait before the next try: 2 s doubling per attempt, at most 1 minute (LAB_ERASE: 30) */
export function retryDelayMs(type: string, attempts: number): number {
  const cap = type === LAB_ERASE ? LAB_ERASE_MAX_DELAY_MS : 60_000
  return Math.min(cap, 2000 * 2 ** attempts)
}

async function recordFailure(
  taskId: string,
  type: string,
  attempts: number,
  maxAttempts: number,
  message: string
) {
  if (attempts >= maxAttempts) {
    await db.backgroundTask.update({
      where: { id: taskId },
      data: { status: "DEAD", lastError: message.slice(0, 400), finishedAt: new Date() },
    })
    // A LAB_ERASE's message is an error code. Nothing else: no requester id, token or user id.
    if (type === LAB_ERASE) console.error(`Background task ${type} is dead: ${message}`)
    return
  }
  const delay = retryDelayMs(type, attempts)
  await db.backgroundTask.update({
    where: { id: taskId },
    data: {
      status: "PENDING",
      lastError: message.slice(0, 400),
      lockedAt: null,
      lockedBy: null,
      runAt: new Date(Date.now() + delay),
    },
  })
}

export async function workOnce(
  signal?: { stopped: boolean },
  deps: WorkerDeps = {},
  types: readonly string[] = MAIN_TASKS
): Promise<boolean> {
  let task: Awaited<ReturnType<typeof claimTask>>
  try {
    task = await claimTask(types)
  } catch (error) {
    console.error("Claim failed", error)
    throw error
  }
  if (!task) return false
  inFlight.add(task.id)
  const heartbeat = setInterval(() => {
    void db.backgroundTask
      .updateMany({
        where: { id: task!.id, status: "RUNNING", lockedBy: WORKER_ID },
        data: { lockedAt: new Date() },
      })
      .catch((error) => console.error("Heartbeat failed", error))
  }, HEARTBEAT_MS)
  heartbeat.unref()
  try {
    if (signal?.stopped) {
      await requeueTask(task.id)
      return true
    }
    if (task.type === SHEET_SYNC) {
      const userId = payloadNumber(task.payload, "userId")
      if (!userId) throw new Error("Task is missing userId")
      const result = await syncSheet(userId)
      if (result.status === "failed") throw new Error(result.message)
    } else if (task.type === LAB_ERASE) {
      // the requester id only; a failure is kept as the error's name (a LabError's code)
      const requester = payloadString(task.payload, "requester")
      if (!requester) throw new Error("Task is missing requester")
      try {
        await (deps.labErase ?? eraseRequesterAtLab)(requester)
      } catch (error) {
        throw new Error(error instanceof Error ? error.name : "lab-erase-failed")
      }
    } else if (task.type === GMAIL_SYNC) {
      // The mailbox is no longer searched: a message is used only when the person picks it in the
      // extension. A task queued before that change finishes without doing anything.
    } else {
      const handler = handlerFor(task.type)
      if (!handler) throw new Error(`Unknown task type ${task.type}`)
      await handler(task.payload, { id: task.id })
    }
    await db.backgroundTask.update({
      where: { id: task.id },
      data: { status: "SUCCEEDED", finishedAt: new Date(), lastError: null },
    })
  } catch (error) {
    if (error instanceof TaskDeferred) {
      try {
        // a deferral is not a try: give back the one claimTask took
        await db.backgroundTask.update({
          where: { id: task.id },
          data: {
            status: "PENDING",
            attempts: { decrement: 1 },
            runAt: error.until,
            lastError: "deferred",
            lockedAt: null,
            lockedBy: null,
          },
        })
      } catch (writeError) {
        console.error("Could not defer task", writeError)
      }
      return true
    }
    const message = error instanceof Error ? error.message : "Task failed"
    try {
      const failed = await db.backgroundTask.findUnique({ where: { id: task.id } })
      await recordFailure(
        task.id,
        task.type,
        failed?.attempts ?? task.attempts,
        failed?.maxAttempts ?? task.maxAttempts,
        message
      )
    } catch (writeError) {
      console.error("Could not record task failure", writeError)
    }
  } finally {
    clearInterval(heartbeat)
    inFlight.delete(task.id)
  }
  return true
}

export async function workerLoop(
  signal?: { stopped: boolean },
  types: readonly string[] = MAIN_TASKS,
  /**
   * requeueOnStop: false leaves the tasks of this process's other loops running when this loop
   * stops (npm run worker lets them finish); the server puts them back, as it exits soon after.
   */
  options: { requeueOnStop?: boolean } = {}
) {
  const mainLoop = types.includes(SHEET_SYNC)
  let backoff = 1000
  let lastRecover = 0
  while (!signal?.stopped) {
    try {
      if (Date.now() - lastRecover > 60_000) {
        await recoverStaleTasks()
        // Edits made in the sheet come in on this beat too (not from a CV_TAILOR-only loop).
        if (mainLoop) await enqueueStaleSheetSyncs()
        lastRecover = Date.now()
      }
      // The company names the extension tells offers apart by; a no-op until a refresh is due.
      if (mainLoop) await maybeSyncCompanyAliases()
      const did = await workOnce(signal, {}, types)
      backoff = 1000
      if (!did && !signal?.stopped) await sleep(5000)
    } catch (error) {
      console.error("Background work error", error)
      await sleep(backoff)
      backoff = Math.min(30_000, backoff * 2)
    }
  }
  if (options.requeueOnStop === false) return
  try {
    await requeueInFlight()
  } catch (error) {
    console.error("Could not requeue in-flight work", error)
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const STARTED = Symbol.for("newrole.backgroundWork")

/**
 * Starts the loop in this process and returns at once. Once per process: register() runs once, and
 * the mark is on globalThis, which outlives a module that next dev loads again. The loop logs a
 * failure and retries with its backoff, so a database that is down never stops the server.
 */
export function startInServer() {
  const scope = globalThis as { [STARTED]?: boolean }
  if (scope[STARTED]) return
  scope[STARTED] = true
  const signal = { stopped: false }
  const stop = (kind: NodeJS.Signals) => {
    if (signal.stopped) return
    signal.stopped = true
    console.log(`newrole.it background work stopping on ${kind}`)
    // Now, not after a grace period: Next exits as soon as its own cleanup ends, and next dev
    // kills its server 100 ms after the signal. In next dev, Ctrl+C exits in this same tick
    // (below), before the write lands. A task that still finishes stays done; one left RUNNING
    // by a process that died first is recovered by recoverStaleTasks after STALE_MS
    // (TAILOR_STALE_MS for a CV_TAILOR).
    void requeueInFlight().catch((error) =>
      console.error("Could not requeue in-flight work", error)
    )
  }
  // Ahead of the handlers that exit the process: Next's own.
  process.prependListener("SIGINT", () => stop("SIGINT"))
  process.prependListener("SIGTERM", () => stop("SIGTERM"))
  console.log("newrole.it background work started: Google Sheet syncs, company names, lab erases")
  void workerLoop(signal).catch((error) =>
    console.error("newrole.it background work stopped", error)
  )
  // CV tailoring has loops of its own, unless `npm run worker` does it in another process.
  if (process.env.TAILOR_WORKER !== "external") {
    registerCvTailor()
    for (let slot = 0; slot < TAILOR_SLOTS; slot++) {
      void workerLoop(signal, [CV_TAILOR]).catch((error) =>
        console.error("newrole.it CV tailoring stopped", error)
      )
    }
  }
}
