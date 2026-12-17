import { BrowseBody, browseIndex } from "src/server/browse"
import { labDb } from "src/server/engine"
import { authorized, searchApiEnabled } from "src/server/token"

export const dynamic = "force-dynamic"

/**
 * newrole.it's Find work listing: `{ locale, filters }` → `{ country, expansion, total, matches }`
 * (src/server/browse.ts), answered at once from the index, writing nothing. Token-protected as
 * /api/search: 404 without JOB_SEARCH_TOKEN, 401 without the token, 400 `{ code: "bad-request" }`
 * on a body that does not parse.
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
  const body = BrowseBody.safeParse(json)
  if (!body.success) return Response.json({ code: "bad-request" }, { status: 400 })
  return Response.json(await browseIndex(labDb(), body.data))
}
