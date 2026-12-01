import { loadAppEnv } from "./root-env"
import "../src/server/http"

/**
 * Imported first by the lab's scripts: the lab's .env files, then the repository root's
 * (scripts/root-env.js), the lab's HTTP client for @newrole/ats, and the database the engine may
 * write to (src/server/lab-database.ts).
 */
loadAppEnv()

export { labDatabase } from "../src/server/lab-database"
