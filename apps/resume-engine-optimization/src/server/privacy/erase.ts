import { Prisma } from "@prisma/client"
import db from "db"
import { revokeGmailAccess } from "src/server/gmail/service"
import {
  createLabClient,
  jobSearchConfig,
  requesterId,
  type LabConfig,
} from "src/server/job-search/client"
import { INTERVIEW_LIMITS } from "src/server/interview/types"
import { PERSONAL_LLM_PURPOSES } from "src/server/llm/client"
import { enqueueLabErase, GMAIL_SYNC, SHEET_SYNC } from "src/server/queue/enqueue"

type Writer = Prisma.TransactionClient | typeof db

/**
 * The jobs lab's side of an erase: the opaque id the lab knows the person by, and the lab's erase of
 * that id (DELETE /api/requester/:id), which throws when it fails.
 */
export type LabEraser = {
  requester: (userId: number) => string
  erase: (requester: string) => Promise<void>
}

export type EraseOptions = {
  /** The lab's erase; null for none. Without it: the lab's, when the switch is on */
  lab?: LabEraser | null
}

/** The lab's erase for the person's requester id (requesterId); null with the switch off. */
export function labEraser(
  config: LabConfig | null = jobSearchConfig(),
  fetchImpl?: typeof fetch
): LabEraser | null {
  if (!config) return null
  const lab = createLabClient(config, fetchImpl)
  return {
    requester: (userId) => requesterId(userId, config.token),
    erase: (requester) => lab.erase(requester),
  }
}

/**
 * A queued LAB_ERASE, as the background worker runs it: the lab's erase of the requester with the
 * switch as it is now. Throws (and so is tried again) when the lab fails or the switch is off.
 */
export async function eraseRequesterAtLab(
  requester: string,
  config: LabConfig | null = jobSearchConfig()
): Promise<void> {
  const lab = labEraser(config)
  if (!lab) throw Object.assign(new Error("off"), { name: "off" })
  await lab.erase(requester)
}

/** The error's kind only: a LabError's name is its code. Never the user id, the requester or the token. */
const kindOf = (error: unknown) => (error instanceof Error ? error.name : typeof error)

/**
 * After the local erase: the lab holds the person's filters and matches under an opaque requester
 * id. Tried once now; when that fails, a LAB_ERASE task with the requester id only tries again in
 * the background (src/server/queue/worker.ts). Neither ever stops the erase, and a failure is
 * logged by its code only.
 */
async function eraseAtLab(userId: number, options: EraseOptions): Promise<void> {
  const lab = options.lab === undefined ? labEraser() : options.lab
  if (!lab) return
  const requester = lab.requester(userId)
  try {
    await lab.erase(requester)
    return
  } catch (error) {
    console.error("[privacy] lab erase failed, queued to try again:", kindOf(error))
  }
  await enqueueLabErase(requester).catch((error: unknown) => {
    console.error("[privacy] lab erase could not be queued:", kindOf(error))
  })
}

/**
 * Removes the CV, the parsed profile, the facts the person added on matches, profile audits, the
 * evaluations of offers, the offer searches and the company briefs made from them (they quote the CV and the
 * profile), and CV-derived model cache rows; then the jobs lab's copy of the searches.
 */
export async function eraseProfile(userId: number, options: EraseOptions = {}) {
  await deleteProfileRows(userId, db)
  await eraseAtLab(userId, options)
}

async function deleteProfileRows(userId: number, client: Writer) {
  await client.offerEvaluation.deleteMany({ where: { userId } })
  await client.offerSearch.deleteMany({ where: { userId } })
  await client.companyBrief.deleteMany({ where: { userId } })
  await client.profileAuditRun.deleteMany({ where: { userId } })
  await client.candidateProfile.deleteMany({ where: { userId } })
  await client.candidateFact.deleteMany({ where: { userId } })
  await client.llmCache.deleteMany({
    where: { userId, purpose: { in: [...PERSONAL_LLM_PURPOSES] } },
  })
}

/**
 * Removes the account and every personal row tied to it, then the jobs lab's copy of the searches.
 * Audit events stay as action names only: the user id and metadata are cleared.
 */
export async function eraseAccount(userId: number, options: EraseOptions = {}) {
  const user = await db.user.findUnique({ where: { id: userId } })
  if (!user) return { deleted: "missing" as const }

  // Outside the transaction: an unreachable Google must not keep the account from being deleted.
  await revokeGmailAccess(userId).catch(() => false)

  await db.$transaction(async (tx) => {
    const runs = await tx.searchRun.findMany({
      where: { savedSearch: { userId } },
      select: { id: true },
    })
    const runIds = runs.map((run) => run.id)
    if (runIds.length) {
      await tx.discoveryRun.deleteMany({ where: { searchRunId: { in: runIds } } })
      const tasks = await tx.backgroundTask.findMany({
        where: {
          OR: runIds.map((id) => ({
            payload: { path: ["searchRunId"], equals: id },
          })),
        },
        select: { id: true },
      })
      if (tasks.length) {
        await tx.backgroundTask.deleteMany({
          where: { id: { in: tasks.map((task) => task.id) } },
        })
      }
    }

    await tx.backgroundTask.deleteMany({
      where: {
        type: { in: [SHEET_SYNC, GMAIL_SYNC] },
        payload: { path: ["userId"], equals: userId },
      },
    })
    // Applications, CVs, the offers kept with their text and their evaluations, the company
    // briefs, answers, interview stories and preparations, API tokens, the sheet and Gmail links
    // and the mail log cascade with the user row below.
    await tx.savedSearch.deleteMany({ where: { userId } })
    await tx.offerFeedback.deleteMany({ where: { userId } })
    await tx.watchedCompany.deleteMany({ where: { userId } })
    await deleteProfileRows(userId, tx)
    await tx.llmCache.deleteMany({ where: { userId } })
    await tx.auditEvent.updateMany({
      where: { userId },
      data: { userId: null, metadata: Prisma.DbNull },
    })
    await tx.token.deleteMany({ where: { userId } })
    await tx.session.deleteMany({ where: { userId } })
    await tx.loginLink.deleteMany({ where: { email: user.email } })
    await tx.authRateLimit.deleteMany({
      where: {
        key: {
          in: [
            `email:${user.email}`,
            `search:${userId}`,
            INTERVIEW_LIMITS.draft.key(userId),
            INTERVIEW_LIMITS.prep.key(userId),
          ],
        },
      },
    })
    await tx.user.delete({ where: { id: userId } })
  })
  await eraseAtLab(userId, options)

  return { deleted: "account" as const }
}
