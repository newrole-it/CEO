import { offerPay } from "@newrole/cv-core/evaluation"
import { describe, expect, it } from "vitest"
import { monthlyPay, payOf } from "./results"
import type { SearchResultView } from "src/server/offer-search/service"

const pay = (salaryMin: number | null, salaryMax: number | null, salaryCurrency: string | null) =>
  ({ salaryMin, salaryMax, salaryCurrency }) as SearchResultView

describe("payOf", () => {
  it("reads the pay as offerPay reads it when the offer's text says nothing", () => {
    const cases = [
      pay(20000, 26000, "PLN/month"),
      pay(null, 240000, "pln/YEAR"),
      pay(150, null, "EUR/hour"),
      pay(0, 9000, "USD"),
      pay(5000, 7000, null),
      pay(null, null, "PLN/month"),
      pay(-1, 0, "PLN/day"),
    ]
    for (const job of cases) {
      const expected = offerPay(job, "")
      expect(payOf(job)).toEqual(
        expected && {
          min: expected.min,
          max: expected.max,
          currency: expected.currency,
          period: expected.period,
        }
      )
    }
  })
})

describe("monthlyPay", () => {
  it("is the top of the range a month in the given currency, else null", () => {
    expect(monthlyPay(pay(20000, 26000, "PLN/month"), "PLN")).toBe(26000)
    expect(monthlyPay(pay(null, 240000, "PLN/year"), "pln")).toBe(20000)
    expect(monthlyPay(pay(18000, null, "PLN/month"), "PLN")).toBe(18000)
    expect(monthlyPay(pay(20000, 26000, "EUR/month"), "PLN")).toBeNull()
    expect(monthlyPay(pay(150, 200, "PLN/hour"), "PLN")).toBeNull()
    expect(monthlyPay(pay(800, 1000, "PLN/day"), "PLN")).toBeNull()
    expect(monthlyPay(pay(20000, 26000, "PLN"), "PLN")).toBeNull()
    expect(monthlyPay(pay(null, null, "PLN/month"), "PLN")).toBeNull()
  })
})
