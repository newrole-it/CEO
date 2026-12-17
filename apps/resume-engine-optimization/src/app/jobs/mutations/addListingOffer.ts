"use server"
import { getLocale } from "src/app/i18n/server"
import { requireMember } from "src/app/users/guard"
import { addListingOffer } from "src/server/offer-search/listing-evaluate"
import { resolver } from "src/server/rpc"
import { ListingUrlInput, withCode } from "./listing-codes"

/** "Add" on a listed offer: `{ jobId }`, or `{ code }` (off, not-listed, or a lab failure); dismissed, closed or unreadable is a NotFoundError. */
export default resolver.pipe(
  resolver.zod(ListingUrlInput),
  resolver.authorize(),
  async ({ url }, ctx) => {
    const userId = requireMember(ctx.session)
    const locale = await getLocale()
    return withCode(() => addListingOffer(userId, url, locale))
  }
)
