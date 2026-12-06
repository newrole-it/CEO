import db from "db"
import type { MatchBand } from "@newrole/cv-core/match"
import type { StepUpdate } from "@newrole/cv-core/progress"
import { parseTailorNotes, type TailorNotes } from "@newrole/cv-core/tailor"
import { findJobByUrl } from "src/server/applications/service"
import { postingUrlCandidates } from "src/server/autofill/job-extract"
import { canonicalApplyUrl } from "src/server/apply-list/linkedin"
import { lacksLinkedInText, putOnList } from "src/server/apply-list/service"
import { enqueueCvTailor, tailorTaskState } from "src/server/apply-list/tailor-task"
import type { CvLanguage } from "src/server/cv/service"
import type { ReadOfferDeps } from "src/server/applications/read-offer"
import { toApplyPath } from "src/shared/applications"
import { addOfferByLink, offerLink } from "./service"

/**
 * "Dopasuj CV" on the offer the person has open, from the Chrome extension: the offer is added to
 * theirs by its address and "Dostosuj CV" (src/server/cv/tailor.ts) runs for it from their default
 * CV, in the offer's language. The run is a CV_TAILOR task (src/server/apply-list/tailor-task.ts)
 * that a worker takes up after the request that queued it has answered; the extension asks what
 * it has done so far (the steps kept on the task row) and, when it ends, gets the match in short
 * and the way to the editor.
 */

/** Required requirements the person's data does not show, named in the panel */
const MAX_GAPS = 3

export type FitSummary = {
  score: number | null
  band: MatchBand | null
  /** Requirements the offer marks as required */
  required: { met: number; partial: number; total: number }
  /** The first of them the person's data does not show, in the words of the offer's analysis */
  gaps: string[]
  critical: number
  /** Keywords found, before and after tailoring */
  ats: { before: number | null; after: number | null }
}

export type OfferFit = {
  /** Null when the person does not keep the offer at this address */
  offer: { jobId: string; company: string; title: string; path: string } | null
  /** The CV written for it; `summary` is null when its match was never scored */
  cv: { id: string; path: string; matchPath: string; summary: FitSummary | null } | null
  run: { state: "running" | "failed"; steps: StepUpdate[]; error: string | null } | null
}

export function fitSummary(notes: TailorNotes | null): FitSummary | null {
  const match = notes?.match
  if (!match) return null
  const report = match.report
  const required = report?.groups.required
  return {
    score: report?.score ?? null,
    band: report?.band ?? null,
    required: {
      met: required?.met ?? 0,
      partial: required?.partial ?? 0,
      total: required?.total ?? 0,
    },
    gaps: (report?.requirements ?? [])
      .filter((item) => item.importance === "required" && item.status === "missing")
      .map((item) => item.text)
      .slice(0, MAX_GAPS),
    critical: report?.critical ?? 0,
    ats: { before: match.ats.before.score, after: match.ats.after.score },
  }
}

/** The offer at this address, when the person keeps it or has a CV written for it. */
async function ownOffer(
  userId: number,
  page: { url: string; jobId?: string | null }
): Promise<{ id: string; title: string; company: string } | null> {
  const ids: string[] = []
  if (page.jobId) ids.push(page.jobId)
  else {
    const url = offerLink(page.url)
    // LinkedIn's search pane names the offer by ?currentJobId=N; intake keeps it at /jobs/view/N/
    const candidates = url ? [...postingUrlCandidates(url), canonicalApplyUrl(url)] : []
    for (const candidate of new Set(candidates)) {
      const job = await findJobByUrl(candidate).catch(() => null)
      if (job) ids.push(job.id)
    }
  }
  for (const jobId of new Set(ids)) {
    const [kept, written] = await Promise.all([
      db.userOffer.findUnique({ where: { userId_jobId: { userId, jobId } }, select: { id: true } }),
      db.cvDocument.findFirst({ where: { userId, jobId }, select: { id: true } }),
    ])
    if (!kept && !written) continue
    const job = await db.job.findUnique({
      where: { id: jobId },
      select: { id: true, title: true, company: { select: { name: true } } },
    })
    if (job) return { id: job.id, title: job.title, company: job.company.name }
  }
  return null
}

/** What the extension shows on an open offer: is it the person's, its CV and match, its run. */
export async function offerFit(
  userId: number,
  page: { url: string; jobId?: string | null }
): Promise<OfferFit> {
  const job = await ownOffer(userId, page)
  if (!job) return { offer: null, cv: null, run: null }
  const cv = await db.cvDocument.findFirst({
    where: { userId, jobId: job.id, docType: "CV" },
    select: { id: true, tailorNotes: true },
  })
  const task = await tailorTaskState(userId, job.id)
  return {
    offer: { jobId: job.id, company: job.company, title: job.title, path: `/offers/${job.id}` },
    cv: cv
      ? {
          id: cv.id,
          path: `/cv/${cv.id}`,
          matchPath: `/offers/${job.id}/match`,
          summary: fitSummary(parseTailorNotes(cv.tailorNotes)),
        }
      : null,
    // a task that waits for a worker is a run the person has started: the panel shows it as going
    run: task
      ? {
          state: task.state === "failed" ? "failed" : "running",
          steps: task.steps,
          error: task.error,
        }
      : null,
  }
}

export type QuickTailorStart =
  | { kind: "invalid" }
  /** The page needs the person's check before it becomes an offer; `path` opens that in the app */
  | { kind: "draft"; path: string; company: string | null; title: string | null }
  /**
   * started: a run began. running: one was already going. ready: the offer has its CV. needs-text:
   * a LinkedIn offer without the person's text, which is never read for them; nothing is queued.
   */
  | { kind: "started" | "running" | "ready" | "needs-text"; jobId: string }

/**
 * Adds the offer behind the address and starts tailoring for it, unless a CV for it exists or a
 * task is queued or running: a second click, or a second tab, never writes the CV twice. The
 * offer goes on the apply list, so the form on the employer's page gets its CV. `read` is
 * injectable for tests.
 */
export async function startQuickTailor(input: {
  userId: number
  url: string
  /** The language of the notes for the person: the extension's interface language */
  locale: CvLanguage
  read?: ReadOfferDeps
}): Promise<QuickTailorStart> {
  const { userId, locale } = input
  // a LinkedIn offer under the one address intake keeps it at (src/server/apply-list/linkedin.ts)
  const link = offerLink(input.url)
  const check = await addOfferByLink(userId, link ? canonicalApplyUrl(link) : input.url, input.read)
  if (check.kind === "invalid") return { kind: "invalid" }
  if (check.kind === "draft") {
    return {
      kind: "draft",
      path: toApplyPath(check.url),
      company: check.facts?.company ?? null,
      title: check.facts?.title ?? null,
    }
  }
  const jobId = check.jobId
  await putOnList(userId, jobId)
  const written = await db.cvDocument.findFirst({
    where: { userId, jobId, docType: "CV" },
    select: { id: true },
  })
  if (written) return { kind: "ready", jobId }
  if (await lacksLinkedInText(userId, jobId)) return { kind: "needs-text", jobId }
  const { reused } = await enqueueCvTailor({ userId, jobId, locale })
  return { kind: reused ? "running" : "started", jobId }
}
