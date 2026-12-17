// @vitest-environment jsdom
import { act, createElement, createRef } from "react"
// @ts-expect-error react-dom ships no types and the repository does not install @types/react-dom
import { createRoot } from "react-dom/client"
import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { numberFormat, translator } from "src/app/i18n/copy"
import { PAY_MAX, type SearchFilters } from "src/shared/offer-search"
import { canSaveFilters, draftOf, errorsOf, filtersOf, type FieldErrors } from "./filters-form"
import { FiltersPanel } from "./FiltersPanel"

const noop = () => undefined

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

const BASE: SearchFilters = {
  roles: ["Backend Engineer"],
  level: null,
  skills: [],
  excluded: [],
  places: ["Warszawa"],
  country: "PL",
  relocation: false,
  workMode: "remote",
  minPay: { amount: null, currency: null, period: "month", contract: null },
  contracts: [],
  industries: [],
  industryMode: "prefer",
  languages: [],
  freshnessDays: 30,
}

function render(country: string | null, errors: FieldErrors = {}) {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  const draft = draftOf({ ...BASE, country })
  // no LocaleProvider: the locale context defaults to "pl" (@newrole/ui/locale)
  act(() =>
    root!.render(
      createElement(FiltersPanel, {
        id: "f",
        draft,
        onChange: noop,
        errors,
        open: true,
        onToggle: noop,
        showWeaker: false,
        onShowWeaker: noop,
        canSave: false,
        saving: false,
        onSave: noop,
        canLoadProfile: false,
        onLoadProfile: noop,
        rolesRef: createRef<HTMLInputElement>(),
      })
    )
  )
  return container
}

const options = (node: HTMLElement) =>
  [...node.querySelectorAll<HTMLOptionElement>("#f-country option")].map((option) => [
    option.value,
    option.textContent,
  ])

describe("FiltersPanel", () => {
  it("offers anywhere and a short list of countries named in the interface language", () => {
    const node = render("PL")
    const list = options(node)
    expect(list[0]).toEqual(["", "Dowolny kraj"])
    expect(list.map(([value]) => value)).toEqual(["", "PL", "DE", "GB", "NL", "ES", "FR", "US"])
    // the name comes from Intl.DisplayNames, not from a list written in the code
    const expected = new Intl.DisplayNames(["pl-PL"], { type: "region" }).of("PL")
    expect(list[1]).toEqual(["PL", expected])
    expect(node.querySelector<HTMLSelectElement>("#f-country")?.value).toBe("PL")
  })

  it("keeps a country from the profile that is not on the short list", () => {
    const node = render("IE")
    expect(options(node).map(([value]) => value)).toContain("IE")
    expect(node.querySelector<HTMLSelectElement>("#f-country")?.value).toBe("IE")
  })

  it("anywhere is the empty option", () => {
    const node = render(null)
    expect(node.querySelector<HTMLSelectElement>("#f-country")?.value).toBe("")
  })
})

describe("the pay amount", () => {
  const t = translator("pl")
  const withAmount = (amount: string) => filtersOf({ ...draftOf(BASE), amount })

  it("below 0 or above PAY_MAX is an error on the amount, worded in the interface language", () => {
    for (const amount of ["-1", String(PAY_MAX + 1)]) {
      const found = errorsOf(withAmount(amount), t, "pl")
      expect(found?.fields.amount).toBe(
        t("jobs.f.amount.range", { max: numberFormat("pl").format(PAY_MAX) })
      )
    }
    const en = errorsOf(withAmount("-1"), translator("en"), "en")
    expect(en?.fields.amount).toBe("Enter an amount from 0 to 10,000,000.")
  })

  it("within the range, or empty, is no error", () => {
    expect(errorsOf(withAmount("0"), t, "pl")).toBeNull()
    expect(errorsOf(withAmount(String(PAY_MAX)), t, "pl")).toBeNull()
    expect(errorsOf(withAmount(""), t, "pl")).toBeNull()
  })

  it("an invalid form is never offered for saving to the profile", () => {
    const profile = BASE
    const invalid = withAmount("-1")
    expect(canSaveFilters(invalid, profile, errorsOf(invalid, t, "pl"))).toBe(false)
    const valid = withAmount("15000")
    expect(canSaveFilters(valid, profile, errorsOf(valid, t, "pl"))).toBe(true)
    expect(canSaveFilters(BASE, profile, errorsOf(BASE, t, "pl"))).toBe(false)
  })

  it("the panel draws the amount's error on its field", () => {
    const node = render("PL", { amount: "Wpisz kwotę od 0 do 10 000 000." })
    const input = node.querySelector<HTMLInputElement>("#f-amount")
    expect(input?.getAttribute("aria-invalid")).toBe("true")
    expect(input?.getAttribute("aria-describedby")).toBe("f-amount-error")
    expect(node.querySelector("#f-amount-error")?.textContent).toBe(
      "Wpisz kwotę od 0 do 10 000 000."
    )
  })
})
