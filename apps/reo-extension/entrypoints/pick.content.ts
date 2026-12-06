import { JOB_BOARD_MATCHES, LINKEDIN_MATCHES } from "../lib/hosts.js"
import { startPick } from "../lib/pick.js"

export default defineContentScript({
  matches: [...JOB_BOARD_MATCHES, ...LINKEDIN_MATCHES],
  runAt: "document_idle",
  // Otherwise WXT posts a message of its own into every page this runs on.
  noScriptStartedPostMessage: true,
  main() {
    startPick()
  },
})
