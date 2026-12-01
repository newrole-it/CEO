// @vitest-environment jsdom
import { act, createElement } from "react"
// @ts-expect-error react-dom ships no types and the repository does not install @types/react-dom
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { SearchResultView } from "src/server/offer-search/service"
import { ResultsTable, type ResultActions } from "./ResultsTable"

function result(over: Partial<SearchResultView>): SearchResultView {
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
    salaryMin: 20000,
    salaryMax: 26000,
    salaryCurrency: "PLN/month",
    publishedAt: new Date(Date.now() - 3 * 86_400_000),
    firstSeenAt: null,
    viaIntermediary: false,
    workplace: "HYBRID",
    decision: "apply",
    score: 81,
    gaps: [],
    topGap: null,
    met: null,
    required: null,
    addedAt: null,
    rank: 1,
    labScore: 70,
    labBand: "good",
    labLines: [],
    labReason: null,
    payListed: null,
    labStatus: "ACTIVE",
    role: null,
    strengths: [],
    requirements: [],
    ...over,
  }
}

const noop = () => undefined
const actions = (over: Partial<ResultActions> = {}): ResultActions => ({
  busy: null,
  evaluating: null,
  running: false,
  onAdd: noop,
  onDismiss: noop,
  onEvaluate: noop,
  ...over,
})

let container: HTMLDivElement | null = null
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

type Props = Parameters<typeof ResultsTable>[0]

function draw(props: Omit<Props, "payCurrency"> & { payCurrency?: string }) {
  // no LocaleProvider: the locale context defaults to "pl" (@newrole/ui/locale)
  act(() => root!.render(createElement(ResultsTable, { payCurrency: "PLN", ...props })))
}

function render(props: Omit<Props, "payCurrency"> & { payCurrency?: string }) {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  draw(props)
  return container
}

const titles = (node: HTMLElement) =>
  [...node.querySelectorAll(".jobs-row .jobs-title > span:first-child")].map(
    (span) => span.textContent
  )

const click = (element: Element | null | undefined) => {
  if (!element) throw new Error("no element to click")
  act(() => (element as HTMLElement).click())
}

describe("ResultsTable", () => {
  it("shows one row per offer: evaluated ones, then the ones to evaluate with the lab's score", () => {
    const node = render({
      caption: "Oferty",
      actions: actions(),
      rows: [
        result({
          payListed: true,
          viaIntermediary: true,
          strengths: [{ title: "Node.js w produkcji", why: "", evidence: "" }],
          gaps: [{ text: "Brak Kubernetes", level: "major" }],
        }),
      ],
      pending: [
        result({
          id: "r2",
          title: "Data Engineer",
          outcome: "not-evaluated",
          decision: null,
          score: null,
          labScore: 62,
          payListed: false,
          labLines: [
            { kind: "ok", text: "Umiejętności: SQL" },
            { kind: "warn", text: "Inny poziom" },
          ],
        }),
      ],
    })
    const headers = [...node.querySelectorAll("thead th")]
    expect(headers.map((th) => th.textContent)).toEqual([
      "Ocena",
      "Stanowisko",
      "Widełki",
      "Miejsce",
      "Opublikowano",
      "Dopasowanie",
      "Działania",
    ])
    expect(headers.filter((th) => th.getAttribute("aria-sort") === "none")).toHaveLength(3)
    expect(titles(node)).toEqual(["Backend Engineer", "Data Engineer"])

    const [first, second] = [...node.querySelectorAll(".jobs-row")]
    expect(first.textContent).toContain("Warto aplikować")
    expect(first.textContent).toContain("81/100")
    expect(first.querySelector(".jobs-cell--pay")?.textContent).toMatch(
      /^20\s000–26\s000 PLN miesięcznieoficjalne$/
    )
    expect(first.querySelector(".jobs-cell--place")?.textContent).toBe("Warszawa · Hybrydowo")
    expect(first.querySelector(".jobs-cell--added")?.textContent).toBe("3 dni temu")
    // the role is the row's header; an open row is marked by data-open, not aria-current
    expect(first.querySelector("th.jobs-cell--role")?.getAttribute("scope")).toBe("row")
    expect(first.hasAttribute("aria-current")).toBe(false)
    expect(first.textContent).toContain("Pośrednik")
    expect(first.querySelector(".jobs-fit--ok")?.textContent).toBe(
      "Mocna strona:Node.js w produkcji"
    )
    expect(first.querySelector(".jobs-fit--risk")?.textContent).toBe("Ryzyko:Brak Kubernetes")
    expect(first.querySelector("a.jobs-title")?.getAttribute("target")).toBe("_blank")

    expect(node.querySelector(".jobs-group")?.textContent).toContain("Do oceny: 1 oferta")
    expect(second.textContent).toContain("Wstępna: 62/100")
    expect(second.querySelector(".jobs-cell--pay")?.textContent).not.toContain("oficjalne")
    expect(second.querySelector(".jobs-fit--ok")?.textContent).toContain("Umiejętności: SQL")
    expect(second.querySelector(".jobs-fit--risk")?.textContent).toContain("Inny poziom")
    const evaluate = [...second.querySelectorAll("button")].find((b) => b.textContent === "Oceń")
    expect(evaluate).toBeDefined()
  })

  it("a row or its toggle opens the details: requirements required first, strengths, risks, the lab's lines", () => {
    const node = render({
      caption: "Oferty",
      actions: actions(),
      rows: [
        result({
          role: "Rozwój usług płatności.",
          requirements: [
            { text: "GraphQL", importance: "preferred", status: "missing" },
            { text: "Node.js", importance: "required", status: "met" },
          ],
          strengths: [
            { title: "Node.js", why: "Pięć lat w backendzie", evidence: "Node.js od 2020" },
          ],
          gaps: [{ text: "Brak Kubernetes", level: "critical" }],
          labLines: [{ kind: "ok", text: "Pasuje tryb pracy" }],
          labReason: "Branża pasuje.",
        }),
      ],
    })
    const toggle = node.querySelector<HTMLButtonElement>(".jobs-toggle")!
    const detail = node.querySelector<HTMLTableRowElement>(".jobs-detail-row")!
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(toggle.getAttribute("aria-label")).toBe("Pokaż szczegóły: Backend Engineer")
    expect(toggle.getAttribute("aria-controls")).toBe(detail.id)
    expect(detail.hidden).toBe(true)

    click(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(node.querySelector(".jobs-row")?.hasAttribute("data-open")).toBe(true)
    expect(detail.querySelectorAll("section[aria-label]")).toHaveLength(0)
    expect(detail.hidden).toBe(false)
    const text = detail.textContent ?? ""
    expect(text).toContain("Rozwój usług płatności.")
    expect(text.indexOf("Wymagane")).toBeLessThan(text.indexOf("Mile widziane"))
    expect(text.indexOf("Node.js")).toBeLessThan(text.indexOf("GraphQL"))
    expect(text).toContain("Spełniasz")
    expect(text).toContain("Z Twoich danych: „Node.js od 2020”")
    expect(text).toContain("Luka krytyczna")
    expect(text).toContain("Pasuje tryb pracy")
    expect(text).toContain("Branża pasuje.")
    expect(detail.querySelector("a")?.getAttribute("href")).toBe("https://jobs.example.com/1")

    // a click on the row itself closes it again; a click on its link does not
    click(node.querySelector(".jobs-cell--place"))
    expect(detail.hidden).toBe(true)
    click(node.querySelector("a.jobs-title"))
    expect(detail.hidden).toBe(true)
  })

  it("Widełki sorts in the search's currency a month; other currencies, hour pay and no period go last", () => {
    const node = render({
      caption: "Oferty",
      payCurrency: "PLN",
      actions: actions(),
      rows: [
        result({ id: "a", title: "A", salaryMin: 10000, salaryMax: 12000 }),
        result({ id: "e", title: "E", salaryMax: 9000, salaryCurrency: "EUR/month" }),
        result({
          id: "y",
          title: "Y",
          salaryMin: null,
          salaryMax: 240000,
          salaryCurrency: "PLN/year",
        }),
        result({ id: "h", title: "H", salaryMax: 200, salaryCurrency: "PLN/hour" }),
        result({ id: "b", title: "B", salaryMin: null, salaryMax: null }),
        result({ id: "c", title: "C", salaryMin: 15000, salaryMax: 30000 }),
        result({ id: "n", title: "N", salaryMax: 50000, salaryCurrency: "PLN" }),
      ],
      pending: [
        result({ id: "p1", title: "P1", outcome: "not-evaluated", salaryMax: 5000 }),
        result({
          id: "p2",
          title: "P2",
          outcome: "not-evaluated",
          salaryMax: 120000,
          salaryCurrency: "PLN/year",
        }),
      ],
    })
    const pay = () =>
      [...node.querySelectorAll("thead th")].find((th) => th.textContent === "Widełki")!
    click(pay().querySelector("button"))
    expect(pay().getAttribute("aria-sort")).toBe("descending")
    // 30 000, 240 000 a year = 20 000 a month, 12 000; then the rest as they came
    expect(titles(node)).toEqual(["C", "Y", "A", "E", "H", "B", "N", "P2", "P1"])
    click(pay().querySelector("button"))
    expect(pay().getAttribute("aria-sort")).toBe("ascending")
    expect(titles(node)).toEqual(["A", "Y", "C", "E", "H", "B", "N", "P1", "P2"])
  })

  it("Dismiss names the row after it for the focus, and none after the last row", () => {
    let rows = [result({ id: "a", title: "A" }), result({ id: "b", title: "B" })]
    const calls: (string | null)[] = []
    const onDismiss = (gone: SearchResultView, next: string | null) => {
      calls.push(next)
      rows = rows.filter((row) => row.id !== gone.id)
      draw({ caption: "Oferty", actions: actions({ onDismiss }), rows })
    }
    const node = render({ caption: "Oferty", actions: actions({ onDismiss }), rows })
    const dismissOf = (title: string) =>
      [...node.querySelectorAll(".jobs-row")]
        .find((row) => row.querySelector(".jobs-title")?.textContent?.startsWith(title))
        ?.querySelector<HTMLButtonElement>(".jobs-actions button:nth-child(2)")
    click(dismissOf("A"))
    expect(titles(node)).toEqual(["B"])
    click(dismissOf("B"))
    expect(calls).toEqual(["b", null])
  })

  it("Oceń evaluates that row, and waits while another one is evaluated", () => {
    const onEvaluate = vi.fn()
    const pending = [
      result({ id: "p1", title: "P1", outcome: "not-evaluated", decision: null, score: null }),
      result({ id: "p2", title: "P2", outcome: "not-evaluated", decision: null, score: null }),
    ]
    const node = render({ caption: "Oferty", actions: actions({ onEvaluate }), rows: [], pending })
    const buttons = () =>
      [...node.querySelectorAll<HTMLButtonElement>("button")].filter(
        (button) => button.textContent === "Oceń"
      )
    click(buttons()[1])
    expect(onEvaluate).toHaveBeenCalledWith(pending[1])

    act(() => root!.unmount())
    container!.remove()
    const busy = render({
      caption: "Oferty",
      actions: actions({ onEvaluate, evaluating: "p1" }),
      rows: [],
      pending,
    })
    const waiting = [...busy.querySelectorAll<HTMLButtonElement>(".jobs-row")][1].querySelector(
      ".jobs-cell--score button"
    ) as HTMLButtonElement
    // focusable, so the reason reaches the keyboard; the click does nothing while it waits
    expect(waiting.disabled).toBe(false)
    expect(waiting.getAttribute("aria-disabled")).toBe("true")
    const reason = busy.querySelector(`#${waiting.getAttribute("aria-describedby")}`)
    expect(reason?.textContent).toBe("Oceniamy teraz inną ofertę. Tę ocenisz, gdy skończymy.")
    onEvaluate.mockClear()
    click(waiting)
    expect(onEvaluate).not.toHaveBeenCalled()
  })

  it("Oceń waits while the search still runs, and says why", () => {
    const onEvaluate = vi.fn()
    const pending = [
      result({ id: "p1", title: "P1", outcome: "not-evaluated", decision: null, score: null }),
    ]
    const node = render({
      caption: "Oferty",
      actions: actions({ onEvaluate, running: true }),
      rows: [],
      pending,
    })
    const button = node.querySelector(".jobs-cell--score button") as HTMLButtonElement
    expect(button.textContent).toBe("Oceń")
    expect(button.disabled).toBe(false)
    expect(button.getAttribute("aria-disabled")).toBe("true")
    expect(button.title).toBe("Wyszukiwanie jeszcze trwa. Tę ofertę ocenisz, gdy się skończy.")
    const reason = node.querySelector(`#${button.getAttribute("aria-describedby")}`)
    expect(reason?.textContent).toBe(
      "Wyszukiwanie jeszcze trwa. Tę ofertę ocenisz, gdy się skończy."
    )
    click(button)
    expect(onEvaluate).not.toHaveBeenCalled()
  })
})
