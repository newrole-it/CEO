import { z } from "zod"
import { addToApplyList, listApplyList, removeFromApplyList } from "src/server/apply-list/service"
import {
  errorResponse,
  jsonResponse,
  preflight,
  readJson,
  withToken,
} from "src/server/autofill/http"

export const dynamic = "force-dynamic"

export const OPTIONS = preflight

const Item = z.object({
  url: z.string().trim().min(4).max(2000),
  title: z.string().trim().max(200).optional(),
  company: z.string().trim().max(120).optional(),
  text: z.string().max(60000).optional(),
})

const Body = z.object({
  items: z.array(Item).min(1).max(25),
  /** The extension's interface language, for the notes the tailoring writes */
  locale: z.enum(["pl", "en"]),
})

/** Offers ticked on a board; each answer is a code, never a sentence. */
export const POST = withToken(async (request, { userId }) => {
  const { items, locale } = await readJson(request, Body)
  return jsonResponse(request, { results: await addToApplyList(userId, items, locale) })
})

export const GET = withToken(async (request, { userId }) =>
  jsonResponse(request, { rows: await listApplyList(userId) })
)

export const DELETE = withToken(async (request, { userId }) => {
  const jobId = new URL(request.url).searchParams.get("jobId")?.trim().slice(0, 64)
  if (!jobId) return errorResponse(request, "The jobId parameter is required.", 400)
  await removeFromApplyList(userId, jobId)
  return jsonResponse(request, { ok: true })
})
