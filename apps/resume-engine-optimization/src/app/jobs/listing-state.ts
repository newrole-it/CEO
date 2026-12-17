import type { CopyKey } from "src/app/i18n/copy"
import type { ListingRow } from "src/server/offer-search/listing"
import type { SearchResultView } from "src/server/offer-search/service"
import type { SearchFilters } from "src/shared/offer-search"
import type { ListingCode } from "./mutations/listing-codes"

/**
 * The "Find work" listing's client state that holds no React: the timings, which reply to keep,
 * paging, and how the rows read once evaluations come in (ListingScreen draws them).
 */

/** A filter change asks for the listing once the filters have stood this long. */
export const BROWSE_DELAY_MS = 400
/** The top of the list is evaluated once the filters have stood this long (spec: about 2 s). */
export const EVALUATE_AFTER_MS = 2_000
/** How often the page asks for the evaluations while they run. */
export const POLL_MS = 4_000
/** "Show more" adds this many rows each time. */
export const PAGE_SIZE = 25

/**
 * Each listing request takes the next number; a reply is kept only when no request has started
 * since its own, so a slow reply for older filters never replaces a newer list.
 */
export function createListingState() {
  let latest = 0
  let filters: SearchFilters | null = null
  return {
    /** Starts a request for `filters` and gives back its number. */
    request(next: SearchFilters): number {
      latest += 1
      filters = next
      return latest
    },
    /** False for any request older than the latest one. */
    accept(id: number): boolean {
      return id === latest
    },
    /** The latest request's number (0 before any): a poll started now is stale once it changes. */
    current(): number {
      return latest
    },
    /** The filters of the latest request, null before any. */
    filters(): SearchFilters | null {
      return filters
    },
  }
}

export type ListingState = ReturnType<typeof createListingState>

/**
 * The filters as one string that does not depend on the order of their keys: two filters with the
 * same key list the same offers.
 */
export function filtersKey(filters: SearchFilters): string {
  return JSON.stringify(filters, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value
  )
}

/**
 * The line a code from the listing's RPC (mutations/listing-codes.ts) or a listing's error result
 * reads as. withCode only answers "off", "running", "not-listed" and the lab's codes; the other two
 * that its type allows are worded as the nearest of those.
 */
export function listingErrorKey(code: ListingCode): CopyKey {
  if (code === "no-roles") return "jobs.needsRole"
  if (code === "not-found") return "jobs.err.browse"
  return `jobs.err.${code}`
}

/** What "Oceń" came to, said once the row has moved or left; nothing when it stays where it was. */
const EVALUATED_NOTE: Record<string, CopyKey | undefined> = {
  closed: "jobs.evaluated.closed",
  "screened-out": "jobs.evaluated.screened",
  unreadable: "jobs.evaluated.unreadable",
}

/**
 * The note for "Oceń"'s outcome, its row's reason (from the evaluations read after it) and whether
 * weaker rows are shown: a row screened out because the person already has the posting under
 * another link ("known") is said so, not as a posting that does not fit.
 */
export function evaluatedNote(
  outcome: string,
  reason: string | null | undefined,
  showWeaker: boolean
): CopyKey | undefined {
  if (outcome === "weaker") return showWeaker ? undefined : "jobs.evaluated.weaker"
  if (outcome === "screened-out" && reason === "known") return "jobs.evaluated.known"
  return EVALUATED_NOTE[outcome]
}

/** The first `shown` rows, and how many are left for "Show more". */
export function page<R>(rows: readonly R[], shown: number): { rows: R[]; rest: number } {
  const count = Math.max(0, shown)
  return { rows: rows.slice(0, count), rest: Math.max(0, rows.length - count) }
}

/**
 * Outcomes that take a row off the list: the live read found the posting closed, or the posting
 * itself (or an offer the person already has under another link) does not fit. Their reason is
 * never shown.
 */
const LEAVES: ReadonlySet<string> = new Set(["closed", "screened-out"])

/**
 * The listing's rows with the evaluations known now (`byUrl`, from the page's polls and its own
 * "Oceń", over the evaluation each row came with): dismissed, closed and screened-out rows leave,
 * a row evaluated as a skip moves to the weaker ones (after them), an unreadable one stays where
 * it is. The lab's order is kept within each list.
 */
export function arrange(
  list: { rows: ListingRow[]; weaker: ListingRow[] },
  byUrl: Readonly<Record<string, SearchResultView>>,
  dismissed: ReadonlySet<string>
): { rows: ListingRow[]; weaker: ListingRow[] } {
  const current = (row: ListingRow): ListingRow | null => {
    if (dismissed.has(row.url)) return null
    const evaluation = byUrl[row.url] ?? row.evaluation
    if (evaluation && LEAVES.has(evaluation.outcome)) return null
    return evaluation === row.evaluation ? row : { ...row, evaluation }
  }
  const rows: ListingRow[] = []
  const moved: ListingRow[] = []
  for (const row of list.rows) {
    const next = current(row)
    if (!next) continue
    if (next.evaluation?.decision === "skip") moved.push(next)
    else rows.push(next)
  }
  const weaker = list.weaker.map(current).filter((row): row is ListingRow => row !== null)
  return { rows, weaker: [...weaker, ...moved] }
}
