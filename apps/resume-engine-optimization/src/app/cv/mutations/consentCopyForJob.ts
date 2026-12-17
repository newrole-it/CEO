"use server"
import { resolver } from "src/server/rpc"
import { z } from "zod"
import { CONSENT_COMPANY_MAX } from "@newrole/cv-core/blank"
import { consentCopyForJob } from "src/server/cv/tailor"
import { requireMember } from "src/app/users/guard"
import { rethrowCv } from "../guard"

/** "Wyślij CV ogólne, zmień tylko klauzulę": the general CV for the offer, no model asked. */
export default resolver.pipe(
  resolver.zod(
    z.object({
      jobId: z.string().min(1).max(64),
      baseCvId: z.string().min(1).max(64).optional(),
      /** The company the CV's consent clause names */
      consentCompany: z.string().trim().min(1).max(CONSENT_COMPANY_MAX),
    })
  ),
  async (input, ctx) => {
    const userId = requireMember(ctx.session)
    try {
      return await consentCopyForJob({ ...input, userId })
    } catch (error) {
      rethrowCv(error)
    }
  }
)
