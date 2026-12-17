// @vitest-environment jsdom
import { act, createElement } from "react"
// @ts-expect-error react-dom ships no types and the repository does not install @types/react-dom
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { ListingRow } from "src/server/offer-search/listing"
import type { SearchResultView } from "src/server/offer-search/service"
import { OfferRow, type RowActions } from "./OfferRow"

/**
 * One listing row drawn as the page draws it (ListingScreen itself imports the server actions,
 * which load the database, so it cannot be drawn in a test).
 */

function match(over: Partial<ListingRow> = {}): ListingRow {
  return {
    id: "lab-1",
    url: "https://jobs.example.com/1",
    title: "Backend Engineer",
    company: "Firma",
    viaIntermediary: false,
    location: "Warszawa",
    workMode: "hybrid",
    countries: ["PL"],
    remoteRegions: [],
    seniority: null,
    salaryMin: 20000,
    salaryMax: 26000,
    salaryCurrency: "PLN/month",
    payListed: true,
    publishedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    firstSeenAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    jobStatus: "ACTIVE",
    score: 71.6,
    band: "good",
    reason: "Pasuje rola",
    lines: [
      { kind: "ok", text: "Tytuł pasuje do roli" },
      { kind: "warn", text: "Brak widełek w EUR" },
    ],
    evaluation: null,
    ...over,
  }
}

function evaluation(over: Partial<SearchResultView>): SearchResultView {
  return {
    id: "r1",
    jobId: "j1",
    url: "https://jobs.example.com/1",
    outcome: "ok",
    reason: null,
    factsByModel: false,
    company: "Firma",
    title: "Backend Engineer",
    location: "Warszawa",
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    publishedAt: null,
    firstSeenAt: null,
    viaIntermediary: false,
    workplace: "HYBRID",
    decision: "apply",
    score: 84,
    gaps: [{ text: "Brak Kubernetes", level: "major" }],
    topGap: "Brak Kubernetes",
    met: null,
    required: null,
    addedAt: null,
    rank: null,
    labScore: 72,
    labBand: "good",
    labLines: [],
    labReason: null,
    payListed: true,
    labStatus: "ACTIVE",
    role: "Buduje API płatności",
    strengths: [{ title: "Node.js w produkcji", why: "", evidence: "" }],
    requirements: [],
    ...over,
  }
}

const noop = () => undefined
const actions = (over: Partial<RowActions> = {}): RowActions => ({
  busy: null,
  evaluating: null,
  onAdd: noop,
  onDismiss: noop,
  onEvaluate: noop,
  ...over,
})

let container: HTMLUListElement | null = null
let root: { render: (node: unknown) => void; unmount: () => void } | null = null

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  container = null
  root = null
})

type Props = Parameters<typeof OfferRow>[0]

function render(over: Partial<Props>) {
  container = document.createElement("ul")
  document.body.append(container)
  root = createRoot(container)
  // no LocaleProvider: the locale context defaults to "pl" (@newrole/ui/locale)
  act(() =>
    root!.render(
      createElement(OfferRow, {
        row: match(),
        jobId: null,
        open: false,
        onToggle: noop,
        actions: actions(),
        ...over,
      })
    )
  )
  return container
}

const buttons = (node: HTMLElement) =>
  [...node.querySelectorAll("button")].map((button) => button.textContent?.trim())

describe("OfferRow", () => {
  it("shows the offer as the index lists it: fit, pay marked official, place and mode, and Oceń", () => {
    const node = render({})
    const text = node.textContent ?? ""
    expect(node.querySelector("a.jobs-title")?.getAttribute("href")).toBe(
      "https://jobs.example.com/1"
    )
    expect(text).toContain("Dobre dopasowanie")
    expect(text).toContain("72/100")
    expect(text).toContain("Warszawa · Hybrydowo")
    expect(text).toContain("miesięcznie")
    expect(text).toContain("oficjalne")
    expect(text).toContain("Tytuł pasuje do roli")
    expect(text).toContain("Brak widełek w EUR")
    expect(buttons(node)).toEqual(["Dodaj", "Odrzuć", "Oceń", ""])
  })

  it("an evaluated row carries its decision, the evaluation's fit lines, and no Oceń", () => {
    const node = render({ row: match({ evaluation: evaluation({}) }) })
    const text = node.textContent ?? ""
    expect(text).toContain("Warto aplikować")
    expect(text).toContain("84/100")
    expect(text).toContain("Node.js w produkcji")
    expect(text).toContain("Brak Kubernetes")
    expect(buttons(node)).toEqual(["Dodaj", "Odrzuć", ""])
  })

  it("an unreadable row is marked not checked and keeps Oceń", () => {
    const onEvaluate = vi.fn()
    const node = render({
      row: match({
        evaluation: evaluation({ outcome: "unreadable", reason: "link-only", decision: null }),
      }),
      actions: actions({ onEvaluate }),
    })
    expect(node.textContent).toContain("Nie sprawdzono")
    const evaluate = [...node.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Oceń"
    )
    act(() => evaluate?.click())
    expect(onEvaluate).toHaveBeenCalledTimes(1)
  })

  it("an added row links to the offer instead of Add and Dismiss", () => {
    const node = render({ jobId: "job-9" })
    expect(node.querySelector('a[href="/offers/job-9"]')?.textContent).toBe("Otwórz ofertę")
    expect(buttons(node)).not.toContain("Dodaj")
  })

  it("opened, it shows the details: the role, why it fits, the index's lines", () => {
    const node = render({ row: match({ evaluation: evaluation({}) }), open: true })
    const detail = node.querySelector(".jobs-detail")
    expect(detail?.textContent).toContain("Buduje API płatności")
    expect(detail?.textContent).toContain("Dlaczego pasuje")
    expect(detail?.textContent).toContain("Tytuł pasuje do roli")
  })
})
