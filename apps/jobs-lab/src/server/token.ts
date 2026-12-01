import { timingSafeEqual } from "node:crypto"

/** The search API exists only when JOB_SEARCH_TOKEN is set. */
export function searchApiEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.JOB_SEARCH_TOKEN?.trim())
}

/** `Authorization: Bearer <JOB_SEARCH_TOKEN>`, compared in constant time. False when disabled. */
export function authorized(request: Request, env: NodeJS.ProcessEnv = process.env): boolean {
  const token = env.JOB_SEARCH_TOKEN?.trim()
  if (!token) return false
  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")
  if (!match) return false
  const given = Buffer.from(match[1])
  const wanted = Buffer.from(token)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}
