"use server"
import { requireMember } from "src/app/users/guard"
import { dismissListingOffer } from "src/server/offer-search/listing-evaluate"
import { resolver } from "src/server/rpc"
import { ListingUrlInput, withCode } from "./listing-codes"

/** "Not interested" on a listed offer: `{ ok: true }`, or `{ code: "off" }`. */
export default resolver.pipe(
  resolver.zod(ListingUrlInput),
  resolver.authorize(),
  async ({ url }, ctx) => {
    const userId = requireMember(ctx.session)
    return withCode(() => dismissListingOffer(userId, url).then(() => ({ ok: true as const })))
  }
)
