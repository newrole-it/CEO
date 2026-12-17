"use server"
import { getLocale } from "src/app/i18n/server"
import { requireMember } from "src/app/users/guard"
import { getListingView } from "src/server/offer-search/listing"
import { resolver } from "src/server/rpc"
import { withCode } from "../mutations/listing-codes"

/** The "Find work" listing on open (/jobs), or `{ code: "off" }` with the switch off. */
export default resolver.pipe(resolver.authorize(), async (_input: unknown, ctx) => {
  const userId = requireMember(ctx.session)
  const locale = await getLocale()
  return withCode(() => getListingView(userId, locale))
})
