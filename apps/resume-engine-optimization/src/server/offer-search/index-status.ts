import { createLabClient, type LabConfig, type LabStatus } from "src/server/job-search/client"

/**
 * The lab's index status (GET /api/status) for the "Find work" page's header line, cached per
 * process: the page asks for it on every view, and a lab that hangs must not hold a view up.
 */

/** How long the view waits for the lab's index status; past it the view shows none. */
export const INDEX_BUDGET_MS = 2_000
/** How long one answer of the lab's index status, or its absence, is reused (per process). */
export const INDEX_TTL_MS = 60_000

export type IndexSource = () => Promise<LabStatus>

// per source: when it was asked and its answer (shared by the views asking meanwhile)
const indexAnswers = new WeakMap<IndexSource, { at: number; status: Promise<LabStatus | null> }>()
// the lab client's source, one per config, so its answers are reused across views
let labSource: { key: string; source: IndexSource } | null = null

export function labIndexSource(config: LabConfig): IndexSource {
  const key = `${config.url} ${config.token}`
  if (labSource?.key !== key) {
    const client = createLabClient(config)
    labSource = { key, source: () => client.status() }
  }
  return labSource.source
}

/** The source's answer within INDEX_BUDGET_MS, or null (never throws). */
async function askIndex(source: IndexSource): Promise<LabStatus | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error("timeout"), { name: "timeout" })),
      INDEX_BUDGET_MS
    )
  })
  try {
    return await Promise.race([Promise.resolve().then(source), late])
  } catch (error) {
    // no person data: the error's kind only (a LabError's name is its code)
    console.error(
      "[offer-search] lab status failed:",
      error instanceof Error ? error.name : typeof error
    )
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The lab's index status, asked at most once per INDEX_TTL_MS per source: the page polls the view
 * every few seconds, and a lab that hangs must not hold each poll up.
 */
export function indexStatus(source: IndexSource, now: number): Promise<LabStatus | null> {
  const known = indexAnswers.get(source)
  if (known && now - known.at < INDEX_TTL_MS) return known.status
  const status = askIndex(source)
  indexAnswers.set(source, { at: now, status })
  return status
}
