import { Prisma } from "@prisma/client"
import db from "db"
import type { LlmClient } from "@newrole/llm/common"
import type { StepUpdate } from "@newrole/cv-core/progress"
import { assertOfferReadLimit } from "src/server/auth/magic-link"
import { mergeStep } from "src/server/cv/tailor-progress"
import { tailorCvForJob } from "src/server/cv/tailor"
import { CvError, type CvLanguage } from "src/server/cv/service"
import { readOnlyWhenTailoring } from "src/server/offers/service"
import { readOfferTextById } from "src/server/offers/text"
import { CV_TAILOR } from "src/server/queue/enqueue"
import { TaskDeferred, registerTaskHandler } from "src/server/queue/handlers"
import type { HttpClient } from "src/server/security/safe-fetch"
import { isLinkedInUrl } from "./linkedin"

/**
 * Tailoring a CV for one offer of the apply list, as a background task. The steps the run has
 * done are kept on the task row (payload.steps), so a page reads them from any process.
 */

type Writer = Prisma.TransactionClient | typeof db

export type TailorPayload = {
  userId: number
  jobId: string
  locale: CvLanguage
  steps?: StepUpdate[]
}

export type TailorDeps = { llm?: LlmClient | null; http?: HttpClient }

export type TailorTaskState = {
  state: "waiting" | "running" | "failed"
  steps: StepUpdate[]
  error: string | null
  taskId: string
}

/** Less text than this says too little to tailor a CV by (MIN_TEXT in ./service.ts). */
const MIN_OFFER_TEXT = 200

/** How long a task waits when the person's hourly cap of offer pages read is spent. */
const DEFER_MS = 60 * 60_000

/**
 * Queues the tailoring for one offer; a waiting or running task for the same offer is reused. Two
 * calls at once (a double click, two tabs) wait for each other on a lock for the person and offer,
 * so the second finds the first's task.
 */
export async function enqueueCvTailor(
  input: { userId: number; jobId: string; locale: CvLanguage },
  client: Writer = db
): Promise<{ taskId: string; reused: boolean }> {
  if ("$transaction" in client) return client.$transaction((tx) => enqueueIn(tx, input))
  return enqueueIn(client, input)
}

async function enqueueIn(
  client: Prisma.TransactionClient,
  input: { userId: number; jobId: string; locale: CvLanguage }
): Promise<{ taskId: string; reused: boolean }> {
  await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${CV_TAILOR}:${input.userId}:${input.jobId}`}))`
  const open = await client.backgroundTask.findFirst({
    where: {
      type: CV_TAILOR,
      status: { in: ["PENDING", "RUNNING"] },
      AND: [
        { payload: { path: ["userId"], equals: input.userId } },
        { payload: { path: ["jobId"], equals: input.jobId } },
      ],
    },
    select: { id: true },
  })
  if (open) return { taskId: open.id, reused: true }
  const created = await client.backgroundTask.create({
    data: {
      type: CV_TAILOR,
      payload: { userId: input.userId, jobId: input.jobId, locale: input.locale },
      status: "PENDING",
      maxAttempts: 2,
    },
    select: { id: true },
  })
  return { taskId: created.id, reused: false }
}

function parsePayload(payload: Prisma.JsonValue): TailorPayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  const { userId, jobId, locale } = payload as Record<string, unknown>
  if (typeof userId !== "number" || typeof jobId !== "string" || !jobId) return null
  if (typeof locale !== "string" || !locale) return null
  return { userId, jobId, locale: locale as CvLanguage }
}

function stepsOf(payload: Prisma.JsonValue): StepUpdate[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return []
  const steps = (payload as Record<string, unknown>).steps
  return Array.isArray(steps) ? (steps as StepUpdate[]) : []
}

/** Merges one step into the task row's payload. */
async function writeStep(taskId: string, update: StepUpdate) {
  const row = await db.backgroundTask.findUnique({
    where: { id: taskId },
    select: { payload: true },
  })
  if (!row || !row.payload || typeof row.payload !== "object" || Array.isArray(row.payload)) return
  const steps = mergeStep(stepsOf(row.payload), update)
  await db.backgroundTask.update({
    where: { id: taskId },
    data: { payload: { ...(row.payload as Prisma.JsonObject), steps } as Prisma.InputJsonValue },
  })
}

export async function runCvTailor(
  payload: Prisma.JsonValue,
  deps: TailorDeps & { taskId?: string } = {}
): Promise<void> {
  const parsed = parsePayload(payload)
  if (!parsed) throw new Error("bad-payload")
  const { userId, jobId, locale } = parsed
  const written = await db.cvDocument.findFirst({
    where: { userId, jobId, docType: "CV" },
    select: { id: true },
  })
  if (written) return

  const job = await db.job.findUnique({ where: { id: jobId }, select: { originalUrl: true } })
  if (job && isLinkedInUrl(job.originalUrl)) {
    // LinkedIn is never read in the background: only the text the person pasted is used
    const saved = await db.userOffer.findUnique({
      where: { userId_jobId: { userId, jobId } },
      select: { text: true },
    })
    if (!saved?.text) throw new Error("needs-text")
  }
  if (job && readOnlyWhenTailoring(job.originalUrl)) {
    const saved = await db.userOffer.findUnique({
      where: { userId_jobId: { userId, jobId } },
      select: { text: true },
    })
    if (!saved?.text) {
      try {
        await assertOfferReadLimit(userId)
      } catch {
        throw new TaskDeferred(new Date(Date.now() + DEFER_MS))
      }
      // A board that refuses the app's request (theprotocol.it answers 403, checked 2026-12-10)
      // leaves no text, and a CV written from the title alone is written blind. The offer waits
      // for the text of the page the person opens (the extension sends it), as LinkedIn's do.
      // The read is cached, so tailorCvForJob below does not read the page again.
      const read = await readOfferTextById(jobId, deps.http)
      if (read && read.origin !== "withheld" && read.text.trim().length < MIN_OFFER_TEXT) {
        throw new Error("needs-text")
      }
    }
  }

  // a retry starts clean: the steps of the try before are not the ones of this run
  if (deps.taskId) {
    const row = await db.backgroundTask.findUnique({
      where: { id: deps.taskId },
      select: { payload: true },
    })
    if (row?.payload && typeof row.payload === "object" && !Array.isArray(row.payload)) {
      const { steps: _earlier, ...rest } = row.payload as Prisma.JsonObject
      await db.backgroundTask.update({
        where: { id: deps.taskId },
        data: { payload: rest as Prisma.InputJsonValue },
      })
    }
  }

  // steps arrive one by one and are written in order, not at once
  let writing: Promise<void> = Promise.resolve()
  const taskId = deps.taskId
  const onStep = taskId
    ? (update: StepUpdate) => {
        writing = writing
          .then(() => writeStep(taskId, update))
          .catch((error) => console.error("Could not write tailoring step", error))
      }
    : undefined
  try {
    await tailorCvForJob({ userId, jobId, locale, llm: deps.llm, http: deps.http, onStep })
  } catch (error) {
    if (error instanceof CvError) throw new Error(error.code)
    throw error
  } finally {
    await writing
  }
}

export function registerCvTailor(deps: TailorDeps = {}): void {
  registerTaskHandler(CV_TAILOR, (payload, task) =>
    runCvTailor(payload, { ...deps, taskId: task.id })
  )
}

function stateOf(task: {
  id: string
  status: string
  payload: Prisma.JsonValue
  lastError: string | null
}): TailorTaskState | null {
  const steps = stepsOf(task.payload)
  if (task.status === "PENDING") return { state: "waiting", steps, error: null, taskId: task.id }
  if (task.status === "RUNNING") return { state: "running", steps, error: null, taskId: task.id }
  if (task.status === "DEAD")
    return { state: "failed", steps, error: task.lastError, taskId: task.id }
  return null
}

/** The newest tailoring task for the offer, as the list shows it; null when it succeeded or none. */
export async function tailorTaskState(
  userId: number,
  jobId: string
): Promise<TailorTaskState | null> {
  const task = await db.backgroundTask.findFirst({
    where: {
      type: CV_TAILOR,
      AND: [
        { payload: { path: ["userId"], equals: userId } },
        { payload: { path: ["jobId"], equals: jobId } },
      ],
    },
    orderBy: { createdAt: "desc" },
  })
  return task ? stateOf(task) : null
}

/** tailorTaskState for several offers in one query; an offer whose newest task succeeded is absent. */
export async function tailorTaskStates(
  userId: number,
  jobIds: string[]
): Promise<Map<string, TailorTaskState>> {
  const wanted = new Set(jobIds)
  const tasks = await db.backgroundTask.findMany({
    where: { type: CV_TAILOR, AND: [{ payload: { path: ["userId"], equals: userId } }] },
    orderBy: { createdAt: "desc" },
  })
  const states = new Map<string, TailorTaskState>()
  const seen = new Set<string>()
  for (const task of tasks) {
    const payload = parsePayload(task.payload)
    if (!payload || !wanted.has(payload.jobId) || seen.has(payload.jobId)) continue
    seen.add(payload.jobId)
    const state = stateOf(task)
    if (state) states.set(payload.jobId, state)
  }
  return states
}
