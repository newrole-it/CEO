import { labDb } from "src/server/engine"
import { searchStatus } from "src/server/status"
import { authorized, searchApiEnabled } from "src/server/token"

export const dynamic = "force-dynamic"

/** What the offer index holds. Token-protected: 404 without JOB_SEARCH_TOKEN, 401 without the token. */
export async function GET(request: Request) {
  if (!searchApiEnabled()) return new Response(null, { status: 404 })
  if (!authorized(request)) return Response.json({ error: "unauthorized" }, { status: 401 })
  return Response.json(await searchStatus(labDb()))
}
