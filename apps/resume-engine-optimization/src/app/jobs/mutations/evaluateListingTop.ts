"use server"
import { getLocale } from "src/app/i18n/server"
import { requireMember } from "src/app/users/guard"
import { startListingEvaluation } from "src/server/offer-search/listing-evaluate"
import { resolver } from "src/server/rpc"
import { withCode } from "./listing-codes"

/** Starts evaluating the top of the listing in the background: `{ started }`, or `{ code: "off" }`. */
export default resolver.pipe(resolver.authorize(), async (_input: unknown, ctx) => {
  const userId = requireMember(ctx.session)
  const locale = await getLocale()
  return withCode(() => startListingEvaluation(userId, locale))
})
