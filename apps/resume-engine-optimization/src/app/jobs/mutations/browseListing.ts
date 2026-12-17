"use server"
import { z } from "zod"
import { getLocale } from "src/app/i18n/server"
import { requireMember } from "src/app/users/guard"
import { browseListing } from "src/server/offer-search/listing"
import { resolver } from "src/server/rpc"
import { SearchFilters } from "src/shared/offer-search"
import { withCode } from "./listing-codes"

/** A filter change: the filters become the current listing, which is listed; `{ code: "off" }` with the switch off. */
export default resolver.pipe(
  resolver.zod(z.object({ filters: SearchFilters })),
  resolver.authorize(),
  async ({ filters }, ctx) => {
    const userId = requireMember(ctx.session)
    const locale = await getLocale()
    return withCode(() => browseListing(userId, filters, locale))
  }
)
