import "../mcp/env"
import { CV_TAILOR, TAILOR_SLOTS } from "../src/server/queue/enqueue"
import { registerCvTailor } from "../src/server/apply-list/tailor-task"
import { requeueInFlight, workerLoop } from "../src/server/queue/worker"

/**
 * The CV tailoring worker as a process of its own (`npm run worker`), for when the Next server
 * runs with TAILOR_WORKER=external. Runs TAILOR_SLOTS loops for CV_TAILOR with the handlers that
 * are registered, and stops on SIGINT/SIGTERM.
 */
registerCvTailor()
const signal = { stopped: false }
const stop = (kind: NodeJS.Signals) => {
  if (signal.stopped) return
  signal.stopped = true
  console.error(`newrole.it worker stopping on ${kind}`)
  void requeueInFlight().catch((error) => console.error("Could not requeue in-flight work", error))
}
process.on("SIGINT", () => stop("SIGINT"))
process.on("SIGTERM", () => stop("SIGTERM"))

console.error(`newrole.it worker started: ${TAILOR_SLOTS} CV tailoring loops`)
Promise.all(Array.from({ length: TAILOR_SLOTS }, () => workerLoop(signal, [CV_TAILOR]))).then(
  () => process.exit(0),
  (error) => {
    console.error("newrole.it worker stopped", error)
    process.exit(1)
  }
)
