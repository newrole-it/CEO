import { Prisma } from "@prisma/client"
import db from "db"

type Writer = Prisma.TransactionClient | typeof db

export const SHEET_SYNC = "SHEET_SYNC"
/** No longer queued. The background loop finishes a task left from before; erasing removes it. */
export const GMAIL_SYNC = "GMAIL_SYNC"
/** Waits this long after a change so a burst of edits becomes one Google Sheet write. */
export const SHEET_SYNC_DELAY_MS = 20_000

/**
 * Erase the jobs lab's copy of a person's searches, queued when the erase could not reach the lab
 * at once (src/server/privacy/erase.ts). The payload is the opaque requester id only: no user id,
 * so it outlives the account row, and nothing the lab could tie to the person.
 */
export const LAB_ERASE = "LAB_ERASE"
/**
 * Tries of a LAB_ERASE, with the worker's backoff between them (4 s, doubling, at most 30 minutes:
 * retryDelayMs), so an erase outlives a lab that is down for hours.
 */
export const LAB_ERASE_ATTEMPTS = 24
/** The longest wait between two tries of a LAB_ERASE. Other tasks wait at most a minute. */
export const LAB_ERASE_MAX_DELAY_MS = 30 * 60_000

/** Tailor a CV for one offer of the apply list. Runs in its own loops (TAILOR_SLOTS), not the main one. */
export const CV_TAILOR = "CV_TAILOR"
/** How many CV_TAILOR tasks run at once in one process. */
export const TAILOR_SLOTS = 2

/** The task types newrole.it's background loop runs. The offer index's (@newrole/job-index) are not. */
export const APP_TASKS = [SHEET_SYNC, GMAIL_SYNC, LAB_ERASE, CV_TAILOR] as const

/** What the main loop claims: everything but the slow CV_TAILOR, which has loops of its own. */
export const MAIN_TASKS: readonly string[] = APP_TASKS.filter((type) => type !== CV_TAILOR)

/** Mirror the person's applications to their Google Sheet soon. A pending task is reused. */
export async function enqueueSheetSync(userId: number, client: Writer = db) {
  const pending = await client.backgroundTask.findFirst({
    where: { type: SHEET_SYNC, status: "PENDING", payload: { path: ["userId"], equals: userId } },
    select: { id: true },
  })
  if (pending) return
  await client.backgroundTask.create({
    data: {
      type: SHEET_SYNC,
      payload: { userId },
      status: "PENDING",
      maxAttempts: 2,
      runAt: new Date(Date.now() + SHEET_SYNC_DELAY_MS),
    },
  })
}

/** Erase the requester at the jobs lab in the background. A pending task for it is reused. */
export async function enqueueLabErase(requester: string, client: Writer = db) {
  const pending = await client.backgroundTask.findFirst({
    where: {
      type: LAB_ERASE,
      status: "PENDING",
      payload: { path: ["requester"], equals: requester },
    },
    select: { id: true },
  })
  if (pending) return
  await client.backgroundTask.create({
    data: {
      type: LAB_ERASE,
      payload: { requester },
      status: "PENDING",
      maxAttempts: LAB_ERASE_ATTEMPTS,
    },
  })
}
