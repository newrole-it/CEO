"use server"
import { z } from "zod"
import { requireMember } from "src/app/users/guard"
import db from "db"
import { profilePatch } from "src/server/offer-search/filters"
import { resolver } from "src/server/rpc"
import { SearchFilters } from "src/shared/offer-search"

/** "Save to profile": the profile fields of the filters are written to the person's profile (profilePatch), once per click; the country is not written (the profile has no country field). */
export default resolver.pipe(
  resolver.zod(z.object({ filters: SearchFilters })),
  resolver.authorize(),
  async ({ filters }, ctx) => {
    const userId = requireMember(ctx.session)
    const patch = profilePatch(filters)
    await db.candidateProfile.upsert({
      where: { userId },
      create: { ...patch, userId },
      update: patch,
    })
    return { ok: true as const }
  }
)
