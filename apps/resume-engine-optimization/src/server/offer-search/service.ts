import type { Prisma } from "db"
import { z } from "zod"
import { parseEvaluation, type Decision, type OfferEvaluation } from "@newrole/cv-core/evaluation"
import type { GapLevel, MatchStatus, RequirementImportance } from "@newrole/cv-core/match"

/**
 * "Find work": how one stored result row (OfferSearchResult, the listing's evaluation of an offer)
 * reads on the page. Texts that come from the lab or the evaluation (fit lines, reasons,
 * strengths, gaps, requirements) are content and pass through; everything else is a number, a
 * date or a code.
 */

export type SearchResultView = {
  id: string
  jobId: string | null
  url: string
  outcome: string
  reason: string | null
  factsByModel: boolean
  company: string | null
  title: string | null
  location: string | null
  /** The offer's pay as stored on the Job; salaryCurrency may carry a period ("PLN/month") */
  salaryMin: number | null
  salaryMax: number | null
  salaryCurrency: string | null
  publishedAt: Date | null
  /** When the jobs lab first saw the posting (LabMatch.firstSeenAt) */
  firstSeenAt: Date | null
  /** The company is a recruiter or job platform publishing for an employer it does not name */
  viaIntermediary: boolean | null
  /** The Job's workplaceType: REMOTE | HYBRID | ONSITE | UNKNOWN, null when unknown or unread */
  workplace: string | null
  decision: Decision | null
  score: number | null
  /** The required items the person's data does not fully show, the most serious first */
  gaps: { text: string; level: GapLevel }[]
  topGap: string | null
  met: number | null
  required: number | null
  addedAt: Date | null
  /** A rank the earlier run flow stored when its search ended; the listing writes none (null) */
  rank: number | null
  /** The jobs lab's match (LabMatch): score rounded, band, its fit lines and reason as it gave them */
  labScore: number | null
  labBand: string | null
  labLines: { kind: string; text: string }[]
  labReason: string | null
  /** The pay is stated by the posting itself, not taken from elsewhere */
  payListed: boolean | null
  /** The lab's job status when it matched: ACTIVE | POSSIBLY_CLOSED */
  labStatus: string | null
  /** The expanded row. What the role is (the offer's analysis), null when no model read it */
  role: string | null
  /** Why it fits: from the match, each with evidence found in the person's data */
  strengths: { title: string; why: string; evidence: string }[]
  /**
   * What the role asks for, required first: the match's items with their status, else the
   * analysis' items with status null (requirements not checked)
   */
  requirements: { text: string; importance: RequirementImportance; status: MatchStatus | null }[]
}

export const resultSelect = {
  id: true,
  jobId: true,
  url: true,
  outcome: true,
  reason: true,
  factsByModel: true,
  decision: true,
  score: true,
  evaluation: true,
  addedAt: true,
  rank: true,
  labScore: true,
  labBand: true,
  labLines: true,
  labReason: true,
  payListed: true,
  labStatus: true,
  labFirstSeenAt: true,
  viaIntermediary: true,
  job: {
    select: {
      title: true,
      locationText: true,
      workplaceType: true,
      salaryMin: true,
      salaryMax: true,
      salaryCurrency: true,
      publishedAt: true,
      company: { select: { name: true } },
    },
  },
} as const

export type ResultRow = Prisma.OfferSearchResultGetPayload<{ select: typeof resultSelect }>

const DECISIONS: Decision[] = ["apply", "consider", "skip", "unknown"]

const LabLines = z.array(z.object({ kind: z.string(), text: z.string() }))

function requirementsOf(evaluation: OfferEvaluation | null): SearchResultView["requirements"] {
  if (evaluation?.report) {
    return evaluation.report.requirements.map(({ text, importance, status }) => ({
      text,
      importance,
      status,
    }))
  }
  return (evaluation?.analysis?.requirements ?? []).map(({ text, importance }) => ({
    text,
    importance,
    status: null,
  }))
}

export function viewOf(row: ResultRow): SearchResultView {
  const evaluation = row.evaluation == null ? null : parseEvaluation(row.evaluation)
  const required = evaluation?.dimensions.requirements.required ?? null
  const labLines = LabLines.safeParse(row.labLines)
  const job = row.job
  return {
    id: row.id,
    jobId: row.jobId,
    url: row.url,
    outcome: row.outcome,
    reason: row.reason,
    factsByModel: row.factsByModel,
    company: job?.company.name ?? null,
    title: job?.title ?? null,
    location: job?.locationText ?? null,
    salaryMin: job?.salaryMin ?? null,
    salaryMax: job?.salaryMax ?? null,
    salaryCurrency: job?.salaryCurrency ?? null,
    publishedAt: job?.publishedAt ?? null,
    firstSeenAt: row.labFirstSeenAt,
    viaIntermediary: row.viaIntermediary,
    workplace: job?.workplaceType ?? null,
    decision: DECISIONS.find((decision) => decision === row.decision) ?? null,
    score: row.score,
    gaps: (evaluation?.gaps ?? []).map(({ text, level }) => ({ text, level })),
    topGap: evaluation?.gaps[0]?.text ?? null,
    met: required?.met ?? null,
    required: required?.total ?? null,
    addedAt: row.addedAt,
    rank: row.rank,
    labScore: row.labScore,
    labBand: row.labBand,
    labLines: labLines.success ? labLines.data : [],
    labReason: row.labReason,
    payListed: row.payListed,
    labStatus: row.labStatus,
    role: evaluation?.analysis?.role || null,
    strengths: (evaluation?.lead.strengths ?? []).map(({ title, why, evidence }) => ({
      title,
      why,
      evidence,
    })),
    requirements: requirementsOf(evaluation),
  }
}
