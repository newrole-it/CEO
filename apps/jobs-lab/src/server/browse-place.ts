import {
  canonicalCity,
  placeFacts,
  placeInCountry,
  type PlaceFacts,
} from "@newrole/job-index/jobs/offer-facts"

export type BrowseJobPlace = {
  workplaceType: "REMOTE" | "HYBRID" | "ONSITE" | "UNKNOWN"
  countries: string[]
  remoteRegions: string[]
  locationText: string | null
}

export type BrowseWhere = {
  country: string | null
  workMode: "remote" | "hybrid" | "onsite" | "any"
  places: string[]
  relocation: boolean
}

/** A remote offer fits when it names the country or a remote region covers it. */
function remoteFits(facts: PlaceFacts, country: string): boolean {
  if (facts.countries.includes(country)) return true
  // placeInCountry reads an unstated region (UNKNOWN) as open to everyone; the listing wants an
  // offer with neither a country nor a region left out, so only the regions that name a place count.
  const regions = facts.location.remoteRegions.filter((region) => region !== "UNKNOWN")
  if (!regions.length) return false
  return placeInCountry(
    {
      ...facts,
      countries: [],
      location: { ...facts.location, countries: [], remoteRegions: regions },
    },
    country
  )
}

/** On-site or hybrid: in the country, and in a chosen city unless relocation is on. */
function onsiteFits(facts: PlaceFacts, where: BrowseWhere): boolean {
  if (where.country && !facts.countries.includes(where.country)) return false
  // Only cities count: a country name (or any text that is no known city) is not a city choice.
  const cities = new Set(
    where.places.map((place) => canonicalCity(place)).filter((city): city is string => !!city)
  )
  if (!cities.size || where.relocation) return true
  const city = facts.city ? canonicalCity(facts.city) : null
  return city !== null && cities.has(city)
}

/** Whether the offer's place fits the person's country and work mode (spec: Location rules). */
export function placeAllowed(job: BrowseJobPlace, where: BrowseWhere): boolean {
  const facts = placeFacts({
    locationText: job.locationText,
    countryCode: null,
    workplaceType: job.workplaceType,
    countries: job.countries,
    remoteRegions: job.remoteRegions,
  })
  const mode = job.workplaceType
  const wants = (m: BrowseWhere["workMode"]) => where.workMode === m || where.workMode === "any"

  if (mode === "REMOTE") {
    if (!wants("remote")) return false
    return where.country ? remoteFits(facts, where.country) : true
  }
  if (mode === "HYBRID") return wants("hybrid") && onsiteFits(facts, where)
  if (mode === "ONSITE") return wants("onsite") && onsiteFits(facts, where)
  // Unknown mode: only "any", and only in the country.
  if (where.workMode !== "any") return false
  return onsiteFits(facts, where)
}
