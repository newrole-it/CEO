import type { PrismaClient } from "@newrole/jobs-lab-db"

/**
 * What the index holds, for newrole.it's Find work, and how complete it is.
 * - boardsIndexed: enabled career pages whose offers were all listed at least once
 *   (CareerPage.indexComplete).
 * - boardsInCatalog: catalog boards that passed their checks (CatalogBoard.status "verified"),
 *   the boards the index can grow to.
 * - lastCrawlAt: the latest career page check.
 */
export async function searchStatus(db: PrismaClient) {
  const [activeOffers, possiblyClosed, companies, boardsIndexed, boardsInCatalog, last] =
    await Promise.all([
      db.job.count({ where: { status: "ACTIVE" } }),
      db.job.count({ where: { status: "POSSIBLY_CLOSED" } }),
      db.company.count(),
      db.careerPage.count({ where: { enabled: true, indexComplete: true } }),
      db.catalogBoard.count({ where: { status: "verified" } }),
      db.careerPage.findFirst({
        where: { lastCheckedAt: { not: null } },
        orderBy: { lastCheckedAt: "desc" },
        select: { lastCheckedAt: true },
      }),
    ])
  return {
    activeOffers,
    possiblyClosed,
    companies,
    boardsIndexed,
    boardsInCatalog,
    lastCrawlAt: last?.lastCheckedAt?.toISOString() ?? null,
  }
}
