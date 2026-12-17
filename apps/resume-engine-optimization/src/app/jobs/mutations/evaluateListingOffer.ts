"use server"
import { getLocale } from "src/app/i18n/server"
import { requireMember } from "src/app/users/guard"
import { evaluateListingUrl } from "src/server/offer-search/listing-evaluate"
import { resolver } from "src/server/rpc"
import { ListingUrlInput, withCode } from "./listing-codes"

/** "Evaluate" on a listed offer: its outcome, or `{ code }` (off, not-listed, or a lab failure the page translates); a dismissed one is a NotFoundError. */
export default resolver.pipe(
  resolver.zod(ListingUrlInput),
  resolver.authorize(),
  async ({ url }, ctx) => {
    const userId = requireMember(ctx.session)
    const locale = await getLocale()
    return withCode(() => evaluateListingUrl(userId, url, locale))
  }
)
