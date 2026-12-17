import type { CvCopyKey } from "./copy"

/** The message for a failed tailoring; rethrowCv puts the error code in the message. */
export function tailorErrorKey(error: unknown): CvCopyKey {
  const code = error instanceof Error ? error.message : ""
  if (code === "llm-unavailable") return "tl.err.noModel"
  if (code === "no-base") return "tl.err.noBase"
  if (code === "job-not-found") return "tl.err.noJob"
  return "tl.err.failed"
}

/** The message for a failed consentCopy, which asks no model. */
export function consentCopyErrorKey(error: unknown): CvCopyKey {
  const code = error instanceof Error ? error.message : ""
  if (code === "no-base") return "tl.err.noBase"
  if (code === "job-not-found") return "tl.err.noJob"
  if (code === "no-content") return "tl.err.noContent"
  return "tl.err.copy"
}
