"use server"
import { requireMember } from "src/app/users/guard"
import { listingEvaluations } from "src/server/offer-search/listing-evaluate"
import { resolver } from "src/server/rpc"
import { withCode } from "../mutations/listing-codes"

/** The evaluations on the current listing, by link, and whether they are still running; `{ code: "off" }` with the switch off. */
export default resolver.pipe(resolver.authorize(), async (_input: unknown, ctx) => {
  const userId = requireMember(ctx.session)
  return withCode(() => listingEvaluations(userId))
})
