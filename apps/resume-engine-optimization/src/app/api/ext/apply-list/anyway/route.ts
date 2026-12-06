import { z } from "zod"
import { tailorAnyway } from "src/server/apply-list/service"
import { jsonResponse, preflight, readJson, withToken } from "src/server/autofill/http"

export const dynamic = "force-dynamic"

export const OPTIONS = preflight

const Body = z.object({
  jobId: z.string().trim().min(1).max(64),
  locale: z.enum(["pl", "en"]),
})

/** "Tailor anyway" on a maybe-ready or idle row. */
export const POST = withToken(async (request, { userId }) => {
  const { jobId, locale } = await readJson(request, Body)
  return jsonResponse(request, await tailorAnyway(userId, jobId, locale))
})
