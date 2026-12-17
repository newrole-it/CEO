import db from "db"
import { urlKey } from "src/server/applications/logic"

/**
 * The links (as urlKey) and offers the person already has (Offers, applications), or dismissed in
 * any of their searches. The listing compares the lab's links by urlKey only: the lab's job id is
 * not newrole.it's Job.id.
 */
export async function knownOf(userId: number): Promise<{ urls: Set<string>; jobIds: Set<string> }> {
  const jobUrls = { select: { originalUrl: true, canonicalUrl: true } } as const
  const [kept, applied, dismissed] = await Promise.all([
    db.userOffer.findMany({ where: { userId }, select: { jobId: true, job: jobUrls } }),
    db.application.findMany({
      where: { userId },
      select: { jobId: true, url: true, job: jobUrls },
    }),
    db.offerSearchResult.findMany({
      where: { userId, dismissedAt: { not: null } },
      select: { jobId: true, url: true },
    }),
  ])
  const urls = new Set<string>()
  const jobIds = new Set<string>()
  const add = (url: string | null | undefined) => {
    const key = url ? urlKey(url) : null
    if (key) urls.add(key)
  }
  for (const row of [...kept, ...applied]) {
    add(row.job?.originalUrl)
    add(row.job?.canonicalUrl)
    if (row.jobId) jobIds.add(row.jobId)
  }
  for (const row of [...applied, ...dismissed]) add(row.url)
  for (const row of dismissed) if (row.jobId) jobIds.add(row.jobId)
  return { urls, jobIds }
}
