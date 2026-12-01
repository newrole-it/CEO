import { labDb } from "src/server/engine"
import { startSearch, StartBody } from "src/server/search-api"
import { authorized, searchApiEnabled } from "src/server/token"

export const dynamic = "force-dynamic"

/**
 * Start a search of the index for newrole.it: `{ requester, locale, filters }` →
 * `{ runId, started }` (src/server/search-api.ts). Token-protected: 404 without JOB_SEARCH_TOKEN,
 * 401 without the token, 400 `{ code: "bad-request" }` on a body that does not parse.
 */
export async function POST(request: Request) {
  if (!searchApiEnabled()) return new Response(null, { status: 404 })
  if (!authorized(request)) return Response.json({ error: "unauthorized" }, { status: 401 })
  let json: unknown
  try {
    json = await request.json()
  } catch {
    return Response.json({ code: "bad-request" }, { status: 400 })
  }
  const body = StartBody.safeParse(json)
  if (!body.success) return Response.json({ code: "bad-request" }, { status: 400 })
  return Response.json(await startSearch(labDb(), body.data))
}
