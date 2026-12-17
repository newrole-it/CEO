import { PrismaClient } from "@newrole/jobs-lab-db"
import { configureAts } from "@newrole/ats/host"
import { configureJobIndex } from "@newrole/job-index/host"
import { homeCountry } from "@newrole/job-index/matching/live"
import { labDatabase } from "./env"

/**
 * A Prisma client on the lab's database, bound to the engine. Exits when there is none, or when it
 * would be newrole.it's own (scripts/databases.js). Boards that are read in slices (Workday) read
 * the home country first, so a read the tenant cuts short still has the offers searched here.
 */
export function bindLabDatabase(): PrismaClient {
  const target = labDatabase()
  if ("reason" in target) {
    console.error(`jobs lab: ${target.reason}`)
    process.exit(2)
  }
  const db = new PrismaClient({ datasources: { db: { url: target.url } } })
  configureJobIndex({ db })
  configureAts({ firstCountries: () => [homeCountry()] })
  return db
}
