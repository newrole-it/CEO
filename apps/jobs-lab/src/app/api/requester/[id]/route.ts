import { labDb } from "src/server/engine"
import { eraseRequester, Requester } from "src/server/search-api"
import { authorized, searchApiEnabled } from "src/server/token"

export const dynamic = "force-dynamic"

/**
 * Erase a requester and everything the lab holds for it (src/server/search-api.ts); 204, also when
 * there was nothing. Token-protected: 404 without JOB_SEARCH_TOKEN, 401 without the token, 400
 * `{ code: "bad-request" }` on an id that is not a requester id.
 */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!searchApiEnabled()) return new Response(null, { status: 404 })
  if (!authorized(request)) return Response.json({ error: "unauthorized" }, { status: 401 })
  const requester = Requester.safeParse((await context.params).id)
  if (!requester.success) return Response.json({ code: "bad-request" }, { status: 400 })
  await eraseRequester(labDb(), requester.data)
  return new Response(null, { status: 204 })
}
