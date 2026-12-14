import { listRank } from "src/shared/applications"
import {
  COLD_AFTER_DAYS,
  followupFor,
  type FollowupApplication,
  type FollowupRow,
} from "./followups"

/**
 * The sections of "Aktywne" in the tracker. Pure, so the screen can place a row again right after
 * a status change. Nothing is stored: a section is the status plus the follow-up rule of
 * followups.ts, so the list and the statistics page say the same about one application.
 *
 * progress: past APPLIED. nudge: applied, the day to follow up has come. waiting: applied, not
 * yet. cold: applied, and no contact for COLD_AFTER_DAYS. The follow-up rule alone calls an
 * application cold by the day it was sent, even with a mail last week; here the section says
 * "no reply for 21 days" and one button closes all of it, so the silence itself has to be that
 * long. Such an application stays in nudge.
 */
export const SECTIONS = ["progress", "nudge", "waiting", "cold"] as const
export type Section = (typeof SECTIONS)[number]

export type SectionInput = Pick<
  FollowupApplication,
  | "id"
  | "company"
  | "title"
  | "status"
  | "appliedAt"
  | "statusChangedAt"
  | "nextStep"
  | "nextStepAt"
>

export type Placed<T> = { row: T; section: Section; followup: FollowupRow }

/**
 * Where one application goes, or null when it is not active. lastContactAt is the time of the
 * latest note or mail on its timeline (ISO). The list has no timeline, and needs none: the rule
 * reads only the latest contact, and statusChangedAt already is the latest move.
 */
export function placeApplication<T extends SectionInput>(
  row: T,
  lastContactAt: string | null,
  now: Date
): Placed<T> | null {
  const events = lastContactAt
    ? [{ type: "note", toStatus: null, at: lastContactAt, channel: "web" }]
    : []
  const followup = followupFor({ ...row, events }, now)
  if (!followup) return null
  const section: Section =
    row.status !== "APPLIED"
      ? "progress"
      : followup.state === "cold" && followup.daysQuiet >= COLD_AFTER_DAYS
        ? "cold"
        : followup.state === "waiting"
          ? "waiting"
          : "nudge"
  return { row, section, followup }
}

type Compare = (a: Placed<SectionInput>, b: Placed<SectionInput>) => number

const newestFirst = (a: string, b: string) => new Date(b).getTime() - new Date(a).getTime()

const ORDER: Record<Section, Compare> = {
  // the furthest stage first, then what moved last
  progress: (a, b) =>
    listRank(a.row.status) - listRank(b.row.status) ||
    newestFirst(a.row.statusChangedAt, b.row.statusChangedAt),
  // the longest overdue first
  nudge: (a, b) =>
    b.followup.daysOverdue - a.followup.daysOverdue ||
    b.followup.daysSinceApplied - a.followup.daysSinceApplied,
  waiting: (a, b) => newestFirst(a.row.appliedAt, b.row.appliedAt),
  // the longest silence first
  cold: (a, b) => b.followup.daysQuiet - a.followup.daysQuiet,
}

/** The order inside a section; the id settles a tie, so the list does not jump. */
export function compareInSection(section: Section): Compare {
  return (a, b) => ORDER[section](a, b) || a.row.id.localeCompare(b.row.id)
}

/** The active rows by section, each in its order. contacts: application id → last contact, ISO. */
export function sectionRows<T extends SectionInput>(
  rows: T[],
  contacts: Record<string, string>,
  now: Date
): Record<Section, Placed<T>[]> {
  const out: Record<Section, Placed<T>[]> = { progress: [], nudge: [], waiting: [], cold: [] }
  for (const row of rows) {
    const placed = placeApplication(row, contacts[row.id] ?? null, now)
    if (placed) out[placed.section].push(placed)
  }
  for (const section of SECTIONS) out[section].sort(compareInSection(section))
  return out
}

/** Is the collapsed section shown open: the person opened it, or a search matches a row in it. */
export function coldOpen(opened: boolean, query: string, coldCount: number): boolean {
  return opened || (query.trim() !== "" && coldCount > 0)
}

/** The rows of a batch whose save went through, and the ones to put back. */
export function splitSettled<T>(
  rows: T[],
  results: PromiseSettledResult<unknown>[]
): { done: T[]; failed: T[] } {
  return {
    done: rows.filter((_, index) => results[index]?.status === "fulfilled"),
    failed: rows.filter((_, index) => results[index]?.status !== "fulfilled"),
  }
}
