import { PrismaClient } from "@newrole/jobs-lab-db"
import { configureJobIndex } from "@newrole/job-index/host"
import { labDatabase } from "./lab-database"
import "./http"

// On globalThis so Next's dev hot reload, which re-evaluates this module, keeps one client.
const globalForLab = globalThis as unknown as { labPrisma?: PrismaClient }

/**
 * The lab's Prisma client, bound to the engine on first use and once per process. Throws with the
 * reason when there is no database the lab may use, or when it would be newrole.it's own
 * (src/server/lab-database.ts, the same check the scripts make).
 */
export function labDb(): PrismaClient {
  if (globalForLab.labPrisma) return globalForLab.labPrisma
  const target = labDatabase()
  if ("reason" in target) throw new Error(`jobs lab: ${target.reason}`)
  const db = new PrismaClient({ datasources: { db: { url: target.url } } })
  configureJobIndex({ db })
  globalForLab.labPrisma = db
  return db
}
