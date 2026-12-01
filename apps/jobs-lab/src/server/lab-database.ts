import { labDatabaseUrl, refusal } from "../../scripts/database-urls"

/**
 * The database the engine may write to, for the scripts (scripts/env.ts) and for the server
 * (src/server/engine.ts). That is never newrole.it's own: JOBS_LAB_DATABASE_URL, or DATABASE_URL's
 * database with "_lab" added (scripts/database-urls.js).
 */
export function labDatabase(
  env: NodeJS.ProcessEnv = process.env
): { url: string } | { reason: string } {
  let url: string | null
  try {
    url = labDatabaseUrl(env)
  } catch {
    return { reason: "DATABASE_URL does not parse as a database URL" }
  }
  if (!url)
    return {
      reason:
        "no database: set DATABASE_URL in .env (npm run go writes it) or JOBS_LAB_DATABASE_URL",
    }
  const refused = refusal(url, env)
  return refused ? { reason: refused } : { url }
}
