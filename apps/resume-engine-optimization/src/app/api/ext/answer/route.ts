import { redraftField } from "src/server/autofill/fill"
import {
  AnswerBodySchema,
  jsonResponse,
  preflight,
  readJson,
  withToken,
} from "src/server/autofill/http"

export const dynamic = "force-dynamic"

export const OPTIONS = preflight

/**
 * One field of an application form written again the way the person asked in the extension's
 * side panel. Answers { code: "ok", value, kind }, or a code the panel translates.
 */
export const POST = withToken(async (request, { userId }) => {
  const body = await readJson(request, AnswerBodySchema)
  const result = await redraftField({
    userId,
    page: body.page,
    field: body.field,
    instruction: body.instruction,
    current: body.current,
    guidance: body.guidance,
  })
  return jsonResponse(request, result)
})
