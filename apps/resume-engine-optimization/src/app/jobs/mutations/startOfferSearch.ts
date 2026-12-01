"use server"
import { z } from "zod"
import { getLocale } from "src/app/i18n/server"
import { requireMember } from "src/app/users/guard"
import { OfferSearchError } from "src/server/offer-search/run"
import { startSearchFromForm } from "src/server/offer-search/service"
import { resolver } from "src/server/rpc"
import { SearchFilters } from "src/shared/offer-search"

/**
 * "Search" on /jobs. With `saveToProfile` the profile fields of the filters are written
 * once the search has started (startSearchFromForm). With the switch off (no jobs lab) it answers
 * `{ code: "off" }`, for filters with no role and no skill `{ code: "no-roles" }`, for the
 * interface to translate.
 */
export default resolver.pipe(
  resolver.zod(z.object({ filters: SearchFilters, saveToProfile: z.boolean() })),
  resolver.authorize(),
  async ({ filters, saveToProfile }, ctx) => {
    const userId = requireMember(ctx.session)
    try {
      return await startSearchFromForm(userId, { filters, saveToProfile }, await getLocale())
    } catch (error) {
      if (error instanceof OfferSearchError && error.code === "off") return { code: "off" as const }
      if (error instanceof OfferSearchError && error.code === "no-roles") {
        return { code: "no-roles" as const }
      }
      throw error
    }
  }
)
