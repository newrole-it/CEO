import { salaryCurrencies, seniorityValues } from "@newrole/profile/schema"
import { numberFormat, type CopyKey, type Locale, type T } from "src/app/i18n/copy"
import { filtersDiffer, PAY_MAX, SearchFilters } from "src/shared/offer-search"

/** The filters form of "Znajdź pracę" as typed, and how it turns into SearchFilters and back. */

export const WORK_MODES = ["remote", "hybrid", "onsite", "any"] as const
export const INDUSTRY_MODES = ["stick", "prefer", "any"] as const
export const FRESHNESS = [7, 14, 30] as const

export const oneOf = <V extends string | number>(values: readonly V[], value: unknown): V | null =>
  values.find((candidate) => candidate === value) ?? null

/** The form as typed: lists as comma-separated text, the amount as text, no country as "". */
export type Draft = {
  roles: string
  level: string
  skills: string
  excluded: string
  places: string
  country: string
  relocation: boolean
  workMode: SearchFilters["workMode"]
  amount: string
  currency: string
  period: SearchFilters["minPay"]["period"]
  contract: "" | "uop" | "b2b"
  contracts: string
  industries: string
  industryMode: SearchFilters["industryMode"]
  languages: string
  freshnessDays: SearchFilters["freshnessDays"]
}

export const LISTS = [
  "roles",
  "skills",
  "excluded",
  "places",
  "contracts",
  "industries",
  "languages",
] as const
export type ListField = (typeof LISTS)[number]

export const LIST_LABEL: Record<ListField, CopyKey> = {
  roles: "os.f.roles",
  skills: "os.f.skills",
  excluded: "os.f.excluded",
  places: "os.f.places",
  contracts: "os.f.contracts",
  industries: "os.f.industries",
  languages: "os.f.languages",
}

const split = (text: string) =>
  text
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)

const COUNTRY = /^[A-Z]{2}$/

export function draftOf(filters: SearchFilters): Draft {
  return {
    roles: filters.roles.join(", "),
    level: filters.level ?? "",
    skills: filters.skills.join(", "),
    excluded: filters.excluded.join(", "),
    places: filters.places.join(", "),
    country: filters.country ?? "",
    relocation: filters.relocation,
    workMode: filters.workMode,
    amount: filters.minPay.amount == null ? "" : String(filters.minPay.amount),
    currency: filters.minPay.currency ?? "",
    period: filters.minPay.period,
    contract: filters.minPay.contract ?? "",
    contracts: filters.contracts.join(", "),
    industries: filters.industries.join(", "),
    industryMode: filters.industryMode,
    languages: filters.languages.join(", "),
    freshnessDays: filters.freshnessDays,
  }
}

/** The filters the form holds, not yet checked against the schema's limits. */
export function filtersOf(draft: Draft): SearchFilters {
  // an amount out of range is kept, so the schema refuses it and the form says why (errorsOf)
  const amount = draft.amount.trim() === "" ? null : Number(draft.amount)
  return {
    roles: split(draft.roles),
    level: oneOf(seniorityValues, draft.level),
    skills: split(draft.skills),
    excluded: split(draft.excluded),
    places: split(draft.places),
    country: COUNTRY.test(draft.country) ? draft.country : null,
    relocation: draft.relocation,
    workMode: draft.workMode,
    minPay: {
      amount: amount != null && !Number.isNaN(amount) ? amount : null,
      currency: oneOf(salaryCurrencies, draft.currency),
      period: draft.period,
      contract: draft.contract || null,
    },
    contracts: split(draft.contracts),
    industries: split(draft.industries),
    industryMode: draft.industryMode,
    languages: split(draft.languages),
    freshnessDays: draft.freshnessDays,
  }
}

export type FieldErrors = Partial<Record<ListField | "amount", string>>

/**
 * The schema's own limits, worded per field: a list too long or an item too long, and the pay
 * amount below 0 or above PAY_MAX. Null when the filters pass. Any issue makes the form invalid
 * (not listed, not saved), also one outside these fields, which then leaves `fields` empty.
 */
export function errorsOf(
  filters: SearchFilters,
  t: T,
  locale: Locale
): { fields: FieldErrors } | null {
  const parsed = SearchFilters.safeParse(filters)
  if (parsed.success) return null
  const fields: FieldErrors = {}
  for (const issue of parsed.error.issues) {
    if (issue.path[0] === "minPay" && issue.path[1] === "amount") {
      fields.amount ??= t("jobs.f.amount.range", { max: numberFormat(locale).format(PAY_MAX) })
      continue
    }
    const field = oneOf(LISTS, issue.path[0])
    if (!field || fields[field]) continue
    const max = issue.code === "too_big" ? Number(issue.maximum) : null
    fields[field] =
      max == null
        ? t("os.f.invalid")
        : issue.path.length > 1
          ? t("os.f.tooLong", { max })
          : t("os.f.tooMany", { max })
  }
  return { fields }
}

/**
 * Whether "Zapisz w profilu" is offered: the form passes the schema (errorsOf gave null) and its
 * profile fields differ from what the profile proposes.
 */
export function canSaveFilters(
  filters: SearchFilters,
  profileFilters: SearchFilters,
  errors: { fields: FieldErrors } | null
): boolean {
  return errors === null && filtersDiffer(filters, profileFilters)
}
