import { labDb } from "src/server/engine"
import { readSearch, Requester } from "src/server/search-api"
import { authorized, searchApiEnabled } from "src/server/token"

export const dynamic = "force-dynamic"

/**
 * One search run of a requester, `?requester=…`: `{ status, phase, progress, matches }`
 * (src/server/search-api.ts). 404 when the run is not that requester's. Token-protected: 404 without
 * JOB_SEARCH_TOKEN, 401 without the token, 400 `{ code: "bad-request" }` without a valid requester.
 */
export async function GET(request: Request, context: { params: Promise<{ runId: string }> }) {
  if (!searchApiEnabled()) return new Response(null, { status: 404 })
  if (!authorized(request)) return Response.json({ error: "unauthorized" }, { status: 401 })
  const requester = Requester.safeParse(new URL(request.url).searchParams.get("requester"))
  if (!requester.success) return Response.json({ code: "bad-request" }, { status: 400 })
  const { runId } = await context.params
  const run = await readSearch(labDb(), runId, requester.data)
  if (!run) return Response.json({ code: "not-found" }, { status: 404 })
  return Response.json(run)
}
