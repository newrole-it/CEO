import { z } from "zod"
import { setApplyText } from "src/server/apply-list/service"
import { jsonResponse, preflight, readJson, withToken } from "src/server/autofill/http"

export const dynamic = "force-dynamic"

export const OPTIONS = preflight

const Body = z.object({
  url: z.string().trim().min(4).max(2000),
  text: z.string().max(60000),
  locale: z.enum(["pl", "en"]),
})

/** The text the person pasted for a LinkedIn offer on the list. */
export const POST = withToken(async (request, { userId }) => {
  const { url, text, locale } = await readJson(request, Body)
  return jsonResponse(request, await setApplyText(userId, url, text, locale))
})
