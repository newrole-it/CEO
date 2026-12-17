import { z } from "zod"
import { LabError, PostingUrl } from "src/server/job-search/client"
import { OfferSearchError } from "src/server/offer-search/errors"
import { NotFoundError } from "src/shared/errors"

/** A listed offer's link: http(s), at most 2048 characters. */
export const ListingUrlInput = z.object({ url: PostingUrl })

export type ListingCode = OfferSearchError["code"] | LabError["code"]

/** The OfferSearchError codes the page translates; the others stay a NotFoundError. */
const PAGE_CODES: ReadonlySet<OfferSearchError["code"]> = new Set(["off", "running", "not-listed"])

/**
 * The code the page translates for an error a listing service throws: the switch off ("off"), a
 * search still running ("running"), a link the lab no longer lists for the filters ("not-listed"),
 * or the lab failing (a LabError's code). Anything else is null.
 */
export function codeOf(error: unknown): ListingCode | null {
  if (error instanceof LabError) return error.code
  if (error instanceof OfferSearchError && PAGE_CODES.has(error.code)) return error.code
  return null
}

/**
 * Runs a listing service call: its value, or `{ code }` for an error codeOf knows (never the
 * error's message); any other OfferSearchError is a NotFoundError, anything else is rethrown.
 */
export async function withCode<T>(run: () => Promise<T> | T): Promise<T | { code: ListingCode }> {
  try {
    return await run()
  } catch (error) {
    const code = codeOf(error)
    if (code) return { code }
    if (error instanceof OfferSearchError) throw new NotFoundError(error.code)
    throw error
  }
}
