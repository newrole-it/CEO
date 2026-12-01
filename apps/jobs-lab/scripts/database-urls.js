// Which database the lab may use, from URLs alone: no filesystem, no Prisma, so the Next server can
// import it as well (src/server/lab-database.ts). scripts/databases.js adds creating and migrating.
const FALLBACK = "postgresql://jobscanner:jobscanner@127.0.0.1:5432/jobscanner"
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

function nameOf(url) {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""))
}

function withName(url, name) {
  const next = new URL(url)
  next.pathname = `/${name}`
  return next.toString()
}

/** host:port/name, without the user and password, for messages. */
function describe(url) {
  const parsed = new URL(url)
  return `${parsed.hostname}:${parsed.port || "5432"}/${nameOf(url)}`
}

/** Two URLs with the same key name one database, whatever user, password or options they carry. */
function databaseKey(url) {
  const parsed = new URL(url)
  const host = parsed.hostname.toLowerCase()
  return `${LOCAL_HOSTS.has(host) ? "localhost" : host}:${parsed.port || "5432"}/${nameOf(url)}`
}

/** JOBS_LAB_DATABASE_URL, or DATABASE_URL's database with "_lab" added. Null without either. */
function labDatabaseUrl(env = process.env) {
  if (env.JOBS_LAB_DATABASE_URL?.trim()) return env.JOBS_LAB_DATABASE_URL.trim()
  if (!env.DATABASE_URL?.trim()) return null
  const name = nameOf(env.DATABASE_URL) || "jobscanner"
  return withName(env.DATABASE_URL, name.endsWith("_lab") ? name : `${name}_lab`)
}

/**
 * The lab's flow tests: JOBS_LAB_TEST_DATABASE_URL, or DATABASE_URL's database with "_lab_test"
 * added. Never newrole.it's test database (DATABASE_URL's with "_test"): the schemas differ.
 */
function labTestDatabaseUrl(env = process.env) {
  if (env.JOBS_LAB_TEST_DATABASE_URL?.trim()) return env.JOBS_LAB_TEST_DATABASE_URL.trim()
  const base = env.DATABASE_URL?.trim() || FALLBACK
  const name = (nameOf(base) || "jobscanner").replace(/(_lab)?(_test)?$/, "")
  return withName(base, `${name}_lab_test`)
}

/** newrole.it's databases, which the lab never migrates: its own and its test database. */
function newroleDatabases(env = process.env) {
  const found = []
  const own = env.DATABASE_URL?.trim()
  if (own) {
    found.push({ url: own, label: "newrole.it's own database (DATABASE_URL)" })
    const name = nameOf(own)
    if (!name.endsWith("_test"))
      found.push({ url: withName(own, `${name}_test`), label: "newrole.it's test database" })
  }
  if (env.TEST_DATABASE_URL?.trim())
    found.push({
      url: env.TEST_DATABASE_URL.trim(),
      label: "newrole.it's test database (TEST_DATABASE_URL)",
    })
  return found
}

/** Why the lab may not use this database, in one line, or null when it may. */
function refusal(url, env = process.env) {
  let key
  try {
    key = databaseKey(url)
  } catch {
    return "the lab's database URL does not parse (JOBS_LAB_DATABASE_URL or DATABASE_URL)"
  }
  const name = nameOf(url)
  if (!/^[A-Za-z0-9_]+$/.test(name))
    return `refusing database name "${name}": letters, digits and _ only`
  for (const other of newroleDatabases(env)) {
    let same = false
    try {
      same = databaseKey(other.url) === key
    } catch {
      // an unreadable DATABASE_URL names no database to protect
    }
    if (same)
      return `refusing ${describe(url)}: it is ${
        other.label
      }. Give the lab a database of its own (apps/jobs-lab/.env.example)`
  }
  return null
}

module.exports = {
  FALLBACK,
  databaseKey,
  describe,
  labDatabaseUrl,
  labTestDatabaseUrl,
  nameOf,
  newroleDatabases,
  refusal,
  withName,
}
