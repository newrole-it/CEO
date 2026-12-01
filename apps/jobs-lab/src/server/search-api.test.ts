import { describe, expect, it } from "vitest"
import {
  filtersToProfile,
  LabFilters,
  MATCH_LIMIT,
  phraseOf,
  StartBody,
  titleExcluded,
} from "./search-api"

const filters: LabFilters = {
  roles: ["Head of Engineering", "Director of Engineering"],
  level: "head",
  skills: ["Kafka", "Kubernetes"],
  excluded: ["Sales"],
  places: ["Warszawa", "Kraków"],
  relocation: true,
  workMode: "hybrid",
  minPay: { amount: 30000, currency: "PLN", period: "month", contract: "b2b" },
  contracts: ["b2b", "uop"],
  industries: ["fintech"],
  industryMode: "stick",
  languages: ["English", "Polish"],
  freshnessDays: 14,
}

describe("filtersToProfile", () => {
  it("maps every profile field from the filters and nothing personal", () => {
    expect(filtersToProfile(filters)).toEqual({
      headline: null,
      currentTitle: null,
      pastTitles: [],
      yearsExperience: null,
      seniority: "head",
      skills: ["Kafka", "Kubernetes"],
      industries: ["fintech"],
      industryMode: "stick",
      locations: ["Warszawa", "Kraków"],
      homeCity: "Warszawa",
      relocation: true,
      remotePreference: "hybrid",
      salaryFloor: 30000,
      salaryTarget: null,
      salaryCurrency: "PLN",
      salaryPeriod: "month",
      salaryContract: "b2b",
      contracts: ["b2b", "uop"],
      languages: ["English", "Polish"],
    })
  })

  it("keeps empty filters empty", () => {
    const profile = filtersToProfile({
      ...filters,
      level: null,
      places: [],
      workMode: "any",
      minPay: { amount: null, currency: null, period: "year", contract: null },
    })
    expect(profile.seniority).toBeNull()
    expect(profile.homeCity).toBeNull()
    expect(profile.locations).toEqual([])
    expect(profile.remotePreference).toBe("any")
    expect(profile.salaryFloor).toBeNull()
    expect(profile.salaryCurrency).toBeNull()
    expect(profile.salaryPeriod).toBe("year")
    expect(profile.salaryContract).toBeNull()
  })
})

describe("phraseOf", () => {
  it("joins the roles, or the skills without roles", () => {
    expect(phraseOf(filters)).toBe("Head of Engineering / Director of Engineering")
    expect(phraseOf({ ...filters, roles: [] })).toBe("Kafka / Kubernetes")
  })
})

describe("titleExcluded", () => {
  it("matches whole words, whatever the case and accents", () => {
    expect(titleExcluded("Head of Sales", ["sales"])).toBe(true)
    expect(titleExcluded("Kierownik Sprzedaży", ["sprzedazy"])).toBe(true)
    expect(titleExcluded("Salesforce Developer", ["sales"])).toBe(false)
    expect(titleExcluded("Senior C++ Engineer", ["c++"])).toBe(true)
    expect(titleExcluded("Head of Engineering", [])).toBe(false)
  })
})

describe("StartBody", () => {
  const body = { requester: "a".repeat(16), locale: "pl", filters }

  it("accepts newrole.it's request", () => {
    expect(StartBody.parse(body)).toEqual(body)
  })

  it("refuses a requester outside 16-128 characters of [A-Za-z0-9_-]", () => {
    expect(StartBody.safeParse({ ...body, requester: "a".repeat(15) }).success).toBe(false)
    expect(StartBody.safeParse({ ...body, requester: "a".repeat(129) }).success).toBe(false)
    expect(StartBody.safeParse({ ...body, requester: `${"a".repeat(16)}@x` }).success).toBe(false)
    expect(StartBody.safeParse({ ...body, requester: "A_b-" + "9".repeat(124) }).success).toBe(true)
  })

  it("refuses a search with neither roles nor skills, and unknown values", () => {
    const empty = { ...filters, roles: [], skills: [] }
    expect(StartBody.safeParse({ ...body, filters: empty }).success).toBe(false)
    expect(
      StartBody.safeParse({ ...body, filters: { ...filters, freshnessDays: 3 } }).success
    ).toBe(false)
    expect(
      StartBody.safeParse({ ...body, filters: { ...filters, workMode: "office" } }).success
    ).toBe(false)
    expect(StartBody.safeParse({ ...body, filters: { ...filters, name: "x" } }).success).toBe(false)
  })

  it("returns at most 100 matches", () => {
    expect(MATCH_LIMIT).toBe(100)
  })
})
