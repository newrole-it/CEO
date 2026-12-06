import db from "db"
import { matchOffer } from "src/server/applications/offer-status"
import { findJobByUrl } from "src/server/applications/service"
import { postingUrlCandidates } from "src/server/autofill/job-extract"
import { companyMapFor } from "src/server/companies/aliases"
import type { CvLanguage } from "src/server/cv/service"
import { confirmOffer, keepOffer, offerLink } from "src/server/offers/service"
import { CV_TAILOR } from "src/server/queue/enqueue"
import { enqueueCvTailor, tailorTaskState } from "./tailor-task"

/**
 * The apply list: offers ticked on job boards become the person's offers, each queued for a
 * tailored CV. Intake reads no page: the card's company and role make the offer, a LinkedIn offer
 * waits for the text the person pastes (a board's terms forbid keeping its pages).
 */

export type ApplyItem = { url: string; title?: string; company?: string; text?: string }
export type ApplyCode = "queued" | "ready" | "maybe-ready" | "needs-text" | "applied" | "invalid"

export type ApplyRow = {
  jobId: string
  company: string
  title: string
  url: string
  state: "waiting" | "running" | "ready" | "maybe-ready" | "needs-text" | "failed"
  error: string | null
  cvId: string | null
  maybeCvId: string | null
  addedAt: string
}

/** A pasted text shorter than this says too little to tailor a CV by. */
const MIN_TEXT = 200

type KnownJob = { id: string; title: string; originalUrl: string; company: { name: string } }

const knownSelect = {
  id: true,
  title: true,
  originalUrl: true,
  company: { select: { name: true } },
} as const

function isLinkedIn(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === "linkedin.com" || host.endsWith(".linkedin.com")
  } catch {
    return false
  }
}

async function jobForUrl(url: string): Promise<KnownJob | null> {
  for (const candidate of postingUrlCandidates(url)) {
    const job = await findJobByUrl(candidate)
    if (job) {
      return {
        id: job.id,
        title: job.title,
        originalUrl: job.originalUrl || job.canonicalUrl,
        company: job.company,
      }
    }
  }
  return null
}

/**
 * The CV the person tailored for another offer of the same company and role, when there is one.
 * Intake and the list both ask it, so a row says the same in either.
 */
async function maybeReadyCv(
  userId: number,
  job: { id: string; title: string; originalUrl: string; company: { name: string } }
): Promise<string | null> {
  const cvs = await db.cvDocument.findMany({
    where: {
      userId,
      docType: "CV",
      jobId: { not: null, notIn: [job.id] },
      targetCompany: { not: null },
      targetTitle: { not: null },
    },
    select: {
      id: true,
      jobId: true,
      targetCompany: true,
      targetTitle: true,
      createdAt: true,
      job: { select: { originalUrl: true, companyId: true } },
    },
  })
  if (!cvs.length) return null
  const rows = cvs.map((cv) => ({
    id: cv.id,
    jobId: cv.jobId,
    company: cv.targetCompany!,
    title: cv.targetTitle!,
    url: cv.job?.originalUrl ?? null,
    appliedAt: cv.createdAt,
    job: cv.job ? { companyId: cv.job.companyId } : null,
  }))
  const map = await companyMapFor([job.company.name, ...rows.map((row) => row.company)])
  const { applied } = matchOffer(
    rows,
    { url: job.originalUrl, jobId: job.id, company: job.company.name, title: job.title },
    map
  )
  return applied?.row.id ?? null
}

async function ownCvId(userId: number, jobId: string): Promise<string | null> {
  const cv = await db.cvDocument.findFirst({
    where: { userId, jobId, docType: "CV" },
    select: { id: true },
  })
  return cv?.id ?? null
}

async function putOnList(userId: number, jobId: string): Promise<void> {
  const offer = await db.userOffer.findUnique({
    where: { userId_jobId: { userId, jobId } },
    select: { applyListAt: true },
  })
  if (offer && !offer.applyListAt) {
    await db.userOffer.update({
      where: { userId_jobId: { userId, jobId } },
      data: { applyListAt: new Date() },
    })
  }
}

async function addOne(
  userId: number,
  item: ApplyItem,
  locale: CvLanguage
): Promise<{ url: string; code: ApplyCode; jobId?: string; cvId?: string }> {
  const url = offerLink(item.url)
  if (!url) return { url: item.url, code: "invalid" }
  const known = await jobForUrl(url)
  let job: KnownJob
  if (known) {
    job = known
    await keepOffer(
      userId,
      job.id,
      item.text?.trim() ? { text: item.text, origin: "pasted" } : undefined
    )
  } else {
    const company = item.company?.trim()
    const title = item.title?.trim()
    if (!company || !title) return { url: item.url, code: "invalid" }
    const saved = await confirmOffer(userId, {
      url,
      company,
      title,
      text: item.text?.trim() || undefined,
      textOrigin: "pasted",
    })
    if (!("jobId" in saved)) return { url: item.url, code: "invalid" }
    const stored = await db.job.findUnique({ where: { id: saved.jobId }, select: knownSelect })
    if (!stored) return { url: item.url, code: "invalid" }
    job = stored
  }
  const jobId = job.id
  const applied = await db.application.findFirst({ where: { userId, jobId }, select: { id: true } })
  if (applied) return { url: item.url, code: "applied", jobId }

  await putOnList(userId, jobId)
  const cvId = await ownCvId(userId, jobId)
  if (cvId) return { url: item.url, code: "ready", jobId, cvId }
  const task = await tailorTaskState(userId, jobId)
  if (task && task.state !== "failed") return { url: item.url, code: "queued", jobId }
  const similar = task ? null : await maybeReadyCv(userId, job)
  if (similar) return { url: item.url, code: "maybe-ready", jobId, cvId: similar }
  if (isLinkedIn(job.originalUrl) && !(await hasText(userId, jobId))) {
    return { url: item.url, code: "needs-text", jobId }
  }
  await enqueueCvTailor({ userId, jobId, locale })
  return { url: item.url, code: "queued", jobId }
}

async function hasText(userId: number, jobId: string): Promise<boolean> {
  const offer = await db.userOffer.findUnique({
    where: { userId_jobId: { userId, jobId } },
    select: { text: true },
  })
  return Boolean(offer?.text)
}

export async function addToApplyList(
  userId: number,
  items: ApplyItem[],
  locale: CvLanguage
): Promise<{ url: string; code: ApplyCode; jobId?: string; cvId?: string }[]> {
  const answers = []
  for (const item of items) answers.push(await addOne(userId, item, locale))
  return answers
}

async function listedOffer(userId: number, jobId: string) {
  const offer = await db.userOffer.findUnique({
    where: { userId_jobId: { userId, jobId } },
    select: { applyListAt: true },
  })
  return offer?.applyListAt ? offer : null
}

async function queueOrReady(
  userId: number,
  jobId: string,
  locale: CvLanguage
): Promise<"queued" | "ready"> {
  if (await ownCvId(userId, jobId)) return "ready"
  await enqueueCvTailor({ userId, jobId, locale })
  return "queued"
}

export async function setApplyText(
  userId: number,
  url: string,
  text: string,
  locale: CvLanguage
): Promise<{ code: "queued" | "ready" | "not-on-list" | "too-short"; jobId?: string }> {
  if (text.trim().length < MIN_TEXT) return { code: "too-short" }
  const link = offerLink(url)
  const job = link ? await jobForUrl(link) : null
  if (!job || !(await listedOffer(userId, job.id))) return { code: "not-on-list" }
  await keepOffer(userId, job.id, { text, origin: "pasted" })
  return { code: await queueOrReady(userId, job.id, locale), jobId: job.id }
}

/** The button on a maybe-ready row: tailor for this offer too. */
export async function tailorAnyway(
  userId: number,
  jobId: string,
  locale: CvLanguage
): Promise<{ code: "queued" | "ready" | "not-on-list" }> {
  if (!(await listedOffer(userId, jobId))) return { code: "not-on-list" }
  return { code: await queueOrReady(userId, jobId, locale) }
}

/** Off the list. The offer stays the person's; a task not yet taken up is dropped. */
export async function removeFromApplyList(userId: number, jobId: string): Promise<void> {
  await db.userOffer.updateMany({ where: { userId, jobId }, data: { applyListAt: null } })
  await db.backgroundTask.deleteMany({
    where: {
      type: CV_TAILOR,
      status: "PENDING",
      AND: [
        { payload: { path: ["userId"], equals: userId } },
        { payload: { path: ["jobId"], equals: jobId } },
      ],
    },
  })
}

export async function listApplyList(userId: number): Promise<ApplyRow[]> {
  const offers = await db.userOffer.findMany({
    where: { userId, applyListAt: { not: null } },
    orderBy: { applyListAt: "desc" },
    select: {
      jobId: true,
      text: true,
      applyListAt: true,
      job: { select: knownSelect },
    },
  })
  if (!offers.length) return []
  const jobIds = offers.map((offer) => offer.jobId)
  const [applications, cvs] = await Promise.all([
    db.application.findMany({ where: { userId, jobId: { in: jobIds } }, select: { jobId: true } }),
    db.cvDocument.findMany({
      where: { userId, docType: "CV", jobId: { in: jobIds } },
      select: { id: true, jobId: true },
    }),
  ])
  const applied = new Set(applications.map((row) => row.jobId))
  const cvOf = new Map(cvs.map((cv) => [cv.jobId, cv.id]))
  const rows: ApplyRow[] = []
  for (const offer of offers) {
    if (applied.has(offer.jobId)) continue
    const { job } = offer
    const base = {
      jobId: offer.jobId,
      company: job.company.name,
      title: job.title,
      url: job.originalUrl,
      error: null,
      cvId: null,
      maybeCvId: null,
      addedAt: offer.applyListAt!.toISOString(),
    }
    const cvId = cvOf.get(offer.jobId) ?? null
    if (cvId) {
      rows.push({ ...base, state: "ready", cvId })
      continue
    }
    const task = await tailorTaskState(userId, offer.jobId)
    if (task) {
      rows.push({ ...base, state: task.state, error: task.error })
      continue
    }
    const maybeCvId = await maybeReadyCv(userId, job)
    if (maybeCvId) {
      rows.push({ ...base, state: "maybe-ready", maybeCvId })
      continue
    }
    const needsText = isLinkedIn(job.originalUrl) && !offer.text
    rows.push({ ...base, state: needsText ? "needs-text" : "waiting" })
  }
  return rows
}
