import { describe, expect, it } from "vitest"
import { searchStatus } from "./status"

describe("searchStatus", () => {
  it("counts the index through the client it is given", async () => {
    const last = new Date("2026-11-20T10:00:00.000Z")
    const db = {
      job: {
        count: async ({ where }: { where: { status: string } }) =>
          where.status === "ACTIVE" ? 7 : 2,
      },
      company: { count: async () => 4 },
      careerPage: {
        count: async () => 5,
        findFirst: async () => ({ lastCheckedAt: last }),
      },
      catalogBoard: { count: async () => 9 },
    }
    expect(await searchStatus(db as never)).toEqual({
      activeOffers: 7,
      possiblyClosed: 2,
      companies: 4,
      boardsIndexed: 5,
      boardsInCatalog: 9,
      lastCrawlAt: last.toISOString(),
    })
  })

  it("gives a null lastCrawlAt when nothing was read", async () => {
    const db = {
      job: { count: async () => 0 },
      company: { count: async () => 0 },
      careerPage: { count: async () => 0, findFirst: async () => null },
      catalogBoard: { count: async () => 0 },
    }
    expect((await searchStatus(db as never)).lastCrawlAt).toBeNull()
  })

  it("counts what its comment says", async () => {
    const calls: Record<string, unknown[]> = {}
    const count = (name: string) => async (args: unknown) => {
      ;(calls[name] ||= []).push(args)
      return 0
    }
    const db = {
      job: { count: count("job") },
      company: { count: count("company") },
      careerPage: {
        count: count("careerPage"),
        findFirst: async (args: unknown) => {
          calls.last = [args]
          return null
        },
      },
      catalogBoard: { count: count("catalogBoard") },
    }
    await searchStatus(db as never)
    expect(calls.job).toEqual([
      { where: { status: "ACTIVE" } },
      { where: { status: "POSSIBLY_CLOSED" } },
    ])
    expect(calls.careerPage).toEqual([{ where: { enabled: true, indexComplete: true } }])
    expect(calls.catalogBoard).toEqual([{ where: { status: "verified" } }])
    expect(calls.last).toEqual([
      {
        where: { lastCheckedAt: { not: null } },
        orderBy: { lastCheckedAt: "desc" },
        select: { lastCheckedAt: true },
      },
    ])
  })
})
