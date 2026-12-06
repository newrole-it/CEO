import "../mcp/env"
import { CV_TAILOR, TAILOR_SLOTS } from "../src/server/queue/enqueue"
import { registerCvTailor } from "../src/server/apply-list/tailor-task"
import { workerLoop, workerStopper } from "../src/server/queue/worker"

/**
 * The CV tailoring worker as a process of its own (`npm run worker`), for when the Next server
 * runs with TAILOR_WORKER=external. Runs TAILOR_SLOTS loops for CV_TAILOR with the handlers that
 * are registered. The first SIGINT/SIGTERM stops taking tasks and lets the running ones finish;
 * a second puts them back in the queue and exits (workerStopper).
 */
registerCvTailor()
const signal = { stopped: false }
const stop = workerStopper(signal)
process.on("SIGINT", () => void stop("SIGINT"))
process.on("SIGTERM", () => void stop("SIGTERM"))

console.error(`newrole.it worker started: ${TAILOR_SLOTS} CV tailoring loops`)
Promise.all(
  Array.from({ length: TAILOR_SLOTS }, () =>
    workerLoop(signal, [CV_TAILOR], { requeueOnStop: false })
  )
).then(
  () => {
    console.error("newrole.it worker stopped")
    process.exit(0)
  },
  (error) => {
    console.error("newrole.it worker stopped", error)
    process.exit(1)
  }
)
