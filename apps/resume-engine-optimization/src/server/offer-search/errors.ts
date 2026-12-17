/**
 * Codes for the interface. off: the switch (JOB_SEARCH_URL, JOB_SEARCH_TOKEN) is off. no-roles:
 * the filters name no role and no skill, which the lab refuses. not-found: not the person's result.
 * running: the result's search has not finished yet. not-listed: the lab no longer lists that link
 * for the person's current filters.
 */
export type OfferSearchErrorCode = "off" | "no-roles" | "not-found" | "running" | "not-listed"

export class OfferSearchError extends Error {
  constructor(readonly code: OfferSearchErrorCode) {
    super(code)
    this.name = "OfferSearchError"
  }
}
