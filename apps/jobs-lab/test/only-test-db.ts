/**
 * Imported first by every test in this folder, as packages/job-index/test/only-test-db.ts is there.
 * These tests create and delete rows, and without DATABASE_URL Prisma reads .env, which is a real
 * database. Run them with `npm run test:flow -w @newrole/jobs-lab`: it prepares the lab's test
 * database (`<db>_lab_test`, scripts/test-db.mjs) and points DATABASE_URL at it. The engine gets a
 * plain Prisma client on that database, as src/server/engine.ts binds the lab's.
 */
import { PrismaClient } from "@newrole/jobs-lab-db"
import { configureJobIndex } from "@newrole/job-index/host"

const url = process.env.DATABASE_URL ?? ""

if (!/\/[A-Za-z0-9_-]*_test(\?|$)/.test(url)) {
  throw new Error(
    "These tests only run against a database whose name ends in _test. Use npm run test:flow."
  )
}

export const testDb = new PrismaClient({ datasources: { db: { url } } })
configureJobIndex({ db: testDb })
