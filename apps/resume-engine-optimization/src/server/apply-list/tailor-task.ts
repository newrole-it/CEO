import { Prisma } from "@prisma/client"
import db from "db"
import type { LlmClient } from "@newrole/llm/common"
import type { StepUpdate } from "@newrole/cv-core/progress"
import { assertOfferReadLimit } from "src/server/auth/magic-link"
import { mergeStep } from "src/server/cv/tailor-progress"
import { tailorCvForJob } from "src/server/cv/tailor"
import { CvError, type CvLanguage } from "src/server/cv/service"
import { readOnlyWhenTailoring } from "src/server/offers/service"
import { CV_TAILOR } from "src/server/queue/enqueue"
import { TaskDeferred, registerTaskHandler } from "src/server/queue/handlers"
import type { HttpClient } from "src/server/security/safe-fetch"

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

/** How long a task waits when the person's hourly cap of offer pages read is spent. */
const DEFER_MS = 60 * 60_000

/** Queues the tailoring for one offer; a waiting or running task for the same offer is reused. */
export async function enqueueCvTailor(
  input: { userId: number; jobId: string; locale: CvLanguage },
  client: Writer = db
): Promise<{ taskId: string; reused: boolean }> {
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
  if (!task) return null
  const steps = stepsOf(task.payload)
  if (task.status === "PENDING") return { state: "waiting", steps, error: null, taskId: task.id }
  if (task.status === "RUNNING") return { state: "running", steps, error: null, taskId: task.id }
  if (task.status === "DEAD")
    return { state: "failed", steps, error: task.lastError, taskId: task.id }
  return null
}
