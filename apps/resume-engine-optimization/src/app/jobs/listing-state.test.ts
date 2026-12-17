import { describe, expect, it } from "vitest"
import type { ListingRow } from "src/server/offer-search/listing"
import type { SearchResultView } from "src/server/offer-search/service"
import type { SearchFilters } from "src/shared/offer-search"
import {
  arrange,
  createListingState,
  evaluatedNote,
  listingErrorKey,
  page,
  PAGE_SIZE,
} from "./listing-state"

const filters = (roles: string[]): SearchFilters => ({
  roles,
  level: null,
  skills: [],
  excluded: [],
  places: [],
  country: "PL",
  relocation: false,
  workMode: "any",
  minPay: { amount: null, currency: null, period: "month", contract: null },
  contracts: [],
  industries: [],
  industryMode: "prefer",
  languages: [],
  freshnessDays: 30,
})

const row = (url: string, evaluation: Partial<SearchResultView> | null = null): ListingRow =>
  ({
    url,
    id: url,
    title: url,
    band: "good",
    evaluation: evaluation
      ? ({ url, outcome: "ok", decision: null, ...evaluation } as never)
      : null,
  }) as ListingRow

const urls = (rows: ListingRow[]) => rows.map((item) => item.url)

describe("createListingState", () => {
  it("a stale reply is ignored", () => {
    const state = createListingState()
    const first = state.request(filters(["a"]))
    const second = state.request(filters(["ab"]))
    // the first reply comes back after the second request: dropped
    expect(state.accept(first)).toBe(false)
    expect(state.accept(second)).toBe(true)
    const third = state.request(filters(["abc"]))
    expect(state.accept(second)).toBe(false)
    expect(state.accept(third)).toBe(true)
  })
})

describe("page", () => {
  it("paging shows 25 more each time", () => {
    const rows = Array.from({ length: 60 }, (_, index) => index)
    expect(PAGE_SIZE).toBe(25)
    let shown = PAGE_SIZE
    expect(page(rows, shown)).toEqual({ rows: rows.slice(0, 25), rest: 35 })
    shown += PAGE_SIZE
    expect(page(rows, shown)).toEqual({ rows: rows.slice(0, 50), rest: 10 })
    shown += PAGE_SIZE
    expect(page(rows, shown)).toEqual({ rows, rest: 0 })
  })
})

describe("arrange", () => {
  it("closed and screened-out rows leave the list; an unreadable one stays", () => {
    const list = {
      rows: [row("a"), row("b"), row("c"), row("d")],
      weaker: [row("w", { outcome: "screened-out", reason: "known" })],
    }
    const byUrl = {
      a: { outcome: "closed" },
      b: { outcome: "screened-out", reason: "pay-below" },
      c: { outcome: "unreadable", reason: "link-only" },
    } as unknown as Record<string, SearchResultView>
    const arranged = arrange(list, byUrl, new Set())
    expect(urls(arranged.rows)).toEqual(["c", "d"])
    expect(arranged.rows[0].evaluation?.outcome).toBe("unreadable")
    expect(urls(arranged.weaker)).toEqual([])
  })

  it("a row evaluated as a skip moves to the weaker ones", () => {
    const list = { rows: [row("a"), row("b")], weaker: [row("w")] }
    const byUrl = {
      a: { outcome: "weaker", decision: "skip" },
    } as unknown as Record<string, SearchResultView>
    const arranged = arrange(list, byUrl, new Set())
    expect(urls(arranged.rows)).toEqual(["b"])
    expect(urls(arranged.weaker)).toEqual(["w", "a"])
  })

  it("a dismissed row leaves the list", () => {
    const list = { rows: [row("a"), row("b")], weaker: [row("w")] }
    const arranged = arrange(list, {}, new Set(["a", "w"]))
    expect(urls(arranged.rows)).toEqual(["b"])
    expect(urls(arranged.weaker)).toEqual([])
  })
})

describe("listingErrorKey", () => {
  it("words a link the lab no longer lists with its own line", () => {
    expect(listingErrorKey("not-listed")).toBe("jobs.err.not-listed")
    expect(listingErrorKey("lab-failed")).toBe("jobs.err.lab-failed")
    expect(listingErrorKey("not-found")).toBe("jobs.err.browse")
  })
})

describe("evaluatedNote", () => {
  it("says a posting the person already has under another link, not that it does not fit", () => {
    expect(evaluatedNote("screened-out", "known", false)).toBe("jobs.evaluated.known")
    expect(evaluatedNote("screened-out", "pay-below", false)).toBe("jobs.evaluated.screened")
    expect(evaluatedNote("screened-out", undefined, false)).toBe("jobs.evaluated.screened")
  })
  it("says the rest as before", () => {
    expect(evaluatedNote("closed", null, false)).toBe("jobs.evaluated.closed")
    expect(evaluatedNote("unreadable", null, false)).toBe("jobs.evaluated.unreadable")
    expect(evaluatedNote("weaker", null, false)).toBe("jobs.evaluated.weaker")
    expect(evaluatedNote("weaker", null, true)).toBeUndefined()
    expect(evaluatedNote("ok", null, false)).toBeUndefined()
  })
})
