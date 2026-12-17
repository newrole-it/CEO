import { PrismaClient } from "@newrole/jobs-lab-db"
import { configureJobIndex } from "@newrole/job-index/host"
import { labDatabase } from "./lab-database"
import "./http"

// On globalThis so Next's dev hot reload, which re-evaluates this module, keeps one client.
const globalForLab = globalThis as unknown as { labPrisma?: PrismaClient }

// Module-local on purpose: Next dev re-evaluates modules on hot reload and can instantiate them per
// route bundle, and each instance of @newrole/job-index/host has its own unbound state.
let boundHere = false

/**
 * The lab's Prisma client (one per process, on globalThis), bound to the engine in this module
 * instance on its first call here, so every re-evaluated engine/host pair is bound. Throws with the
 * reason when there is no database the lab may use, or when it would be newrole.it's own
 * (src/server/lab-database.ts, the same check the scripts make).
 */
export function labDb(): PrismaClient {
  let db = globalForLab.labPrisma
  if (!db) {
    const target = labDatabase()
    if ("reason" in target) throw new Error(`jobs lab: ${target.reason}`)
    db = new PrismaClient({ datasources: { db: { url: target.url } } })
    globalForLab.labPrisma = db
  }
  if (!boundHere) {
    configureJobIndex({ db })
    boundHere = true
  }
  return db
}
