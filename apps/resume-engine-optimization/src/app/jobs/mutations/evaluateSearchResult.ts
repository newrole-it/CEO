"use server"
import { z } from "zod"
import { getLocale } from "src/app/i18n/server"
import { requireMember } from "src/app/users/guard"
import { evaluateSearchResult } from "src/server/offer-search/service"
import { OfferSearchError } from "src/server/offer-search/run"
import { resolver } from "src/server/rpc"
import { NotFoundError } from "src/shared/errors"

/**
 * "Evaluate" on a result the search did not evaluate: weighs it against the search's filters, as
 * the search does, and gives back its outcome ("ok" or "weaker"), decision and score. It answers
 * `{ code: "off" }` with the switch off and `{ code: "running" }` while the search still runs, for
 * the interface to translate, with no model run; not the person's result is a NotFoundError.
 */
export default resolver.pipe(
  resolver.zod(z.object({ resultId: z.string().min(1).max(64) })),
  resolver.authorize(),
  async ({ resultId }, ctx) => {
    const userId = requireMember(ctx.session)
    try {
      return await evaluateSearchResult(userId, resultId, await getLocale())
    } catch (error) {
      if (error instanceof OfferSearchError && (error.code === "off" || error.code === "running")) {
        return { code: error.code }
      }
      if (error instanceof OfferSearchError) throw new NotFoundError(error.code)
      throw error
    }
  }
)
