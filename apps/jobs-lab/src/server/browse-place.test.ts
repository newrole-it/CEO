import { describe, expect, it } from "vitest"
import { placeAllowed } from "./browse-place"

type Job = Parameters<typeof placeAllowed>[0]
type Where = Parameters<typeof placeAllowed>[1]

const job = (fields: Partial<Job> = {}): Job => ({
  workplaceType: "REMOTE",
  countries: [],
  remoteRegions: [],
  locationText: null,
  ...fields,
})
const where = (fields: Partial<Where> = {}): Where => ({
  country: "PL",
  workMode: "remote",
  places: [],
  relocation: false,
  ...fields,
})

describe("placeAllowed", () => {
  it("remote in PL region is in", () => {
    expect(placeAllowed(job({ remoteRegions: ["PL"] }), where())).toBe(true)
  })

  it("remote EU is in for PL", () => {
    for (const region of ["EU", "EMEA", "WORLD"]) {
      expect(placeAllowed(job({ remoteRegions: [region] }), where())).toBe(true)
    }
  })

  it("remote tied to another country is out", () => {
    expect(placeAllowed(job({ countries: ["US"] }), where())).toBe(false)
    expect(placeAllowed(job({ remoteRegions: ["US"] }), where())).toBe(false)
  })

  it("remote with a PL country is in", () => {
    expect(placeAllowed(job({ countries: ["PL"] }), where())).toBe(true)
  })

  it("remote with no country and no region is out when a country is set", () => {
    expect(placeAllowed(job(), where())).toBe(false)
    expect(placeAllowed(job(), where({ country: null }))).toBe(true)
  })

  it("hybrid in another city is out when cities are chosen", () => {
    const krakow = job({ workplaceType: "HYBRID", countries: ["PL"], locationText: "Kraków" })
    const hybrid = where({ workMode: "hybrid", places: ["Warszawa"] })
    expect(placeAllowed(krakow, hybrid)).toBe(false)
    expect(placeAllowed(krakow, { ...hybrid, relocation: true })).toBe(true)
  })

  it("hybrid in the country with no cities chosen is in", () => {
    const krakow = job({ workplaceType: "HYBRID", countries: ["PL"], locationText: "Kraków" })
    expect(placeAllowed(krakow, where({ workMode: "hybrid" }))).toBe(true)
    expect(placeAllowed(krakow, where({ workMode: "hybrid", places: ["Polska"] }))).toBe(true)
  })

  it("remote filter drops hybrid and unknown", () => {
    for (const workplaceType of ["HYBRID", "UNKNOWN"] as const) {
      expect(placeAllowed(job({ workplaceType, countries: ["PL"] }), where())).toBe(false)
    }
  })

  it("any keeps unknown mode in the country", () => {
    const any = where({ workMode: "any" })
    expect(placeAllowed(job({ workplaceType: "UNKNOWN", countries: ["PL"] }), any)).toBe(true)
    expect(placeAllowed(job({ workplaceType: "UNKNOWN", countries: ["DE"] }), any)).toBe(false)
  })

  it("country null filters by mode only", () => {
    expect(
      placeAllowed(job({ countries: ["US"] }), where({ country: null, workMode: "remote" }))
    ).toBe(true)
  })
})
