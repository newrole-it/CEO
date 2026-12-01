import { intlLocale } from "@newrole/ui/i18n"
import { numberFormat, type Locale, type T } from "src/app/i18n/copy"
import type { SearchResultView } from "src/server/offer-search/service"

/** How the results table reads a row: pay, place, dates and the order of its sortable columns. */

const PAY_PERIODS = ["hour", "day", "month", "year"] as const

const oneOf = <V extends string>(values: readonly V[], value: unknown): V | null =>
  values.find((candidate) => candidate === value) ?? null

const amount = (value: number | null) =>
  value != null && Number.isFinite(value) && value > 0 ? value : null

/**
 * The Job's pay as offerPay reads it (@newrole/cv-core/evaluation) without the offer's text: the
 * amounts above zero, the currency code and the period stated after a slash ("PLN/month", as
 * @newrole/ats/payload stores it). offerPay would also look for the period in the offer's text,
 * which the page does not have; payOf.test.ts checks both read the same.
 */
export function payOf(
  result: Pick<SearchResultView, "salaryMin" | "salaryMax" | "salaryCurrency">
): {
  min: number | null
  max: number | null
  currency: string | null
  period: (typeof PAY_PERIODS)[number] | null
} | null {
  const min = amount(result.salaryMin)
  const max = amount(result.salaryMax)
  if (min == null && max == null) return null
  const [code = "", unit = ""] = (result.salaryCurrency ?? "").trim().split("/")
  return {
    min,
    max,
    currency: code.trim() ? code.trim().toUpperCase() : null,
    period: oneOf(PAY_PERIODS, unit.trim().toLowerCase()),
  }
}

/** "24 000–30 000 PLN miesięcznie": the Job's pay with its period (payOf). */
export function payText(result: SearchResultView, t: T, locale: Locale): string | null {
  const pay = payOf(result)
  if (!pay) return null
  const { min, max } = pay
  const nf = numberFormat(locale)
  const vars = {
    min: min == null ? "" : nf.format(min),
    max: max == null ? "" : nf.format(max),
    currency: pay.currency ?? "",
  }
  const key =
    min != null && max != null
      ? min === max
        ? "os.pay.one"
        : "os.pay.range"
      : min != null
        ? "os.pay.from"
        : "os.pay.upTo"
  const text = t(key, vars).trim()
  return pay.period ? t(`os.pay.per.${pay.period}`, { pay: text }) : text
}

/**
 * The top of the range a month, in `currency` (the search's own); null for pay in another
 * currency, by the hour or day, or with no period stated: those cannot be compared.
 */
export function monthlyPay(result: SearchResultView, currency: string): number | null {
  const pay = payOf(result)
  if (!pay || pay.currency !== currency.toUpperCase()) return null
  const top = pay.max ?? pay.min
  if (top == null) return null
  if (pay.period === "month") return top
  if (pay.period === "year") return top / 12
  return null
}

/** "jobs.example.com/careers/123": the link without its scheme and query, for a row with no title. */
export function hostPath(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.pathname === "/" ? parsed.host : `${parsed.host}${parsed.pathname}`
  } catch {
    return url
  }
}

const WORKPLACE = { REMOTE: "remote", HYBRID: "hybrid", ONSITE: "onsite" } as const

/** "Warszawa · Hybrydowo": the place as the posting names it and the work mode; null for neither. */
export function placeText(result: SearchResultView, t: T): string | null {
  const place = result.location?.trim() || null
  const code = result.workplace && result.workplace in WORKPLACE ? result.workplace : null
  const mode = code ? t(`os.f.workMode.${WORKPLACE[code as keyof typeof WORKPLACE]}`) : null
  if (place && mode) return t("jobs.r.place", { place, mode })
  return place ?? mode
}

const time = (value: Date | string | null): number | null => {
  if (value == null) return null
  const at = new Date(value).getTime()
  return Number.isFinite(at) ? at : null
}

/** The date the "Opublikowano" column shows: the posting's own, else when the jobs lab first saw it. */
export function addedOf(
  result: SearchResultView
): { at: Date; kind: "published" | "firstSeen" } | null {
  const published = time(result.publishedAt)
  if (published != null) return { at: new Date(published), kind: "published" }
  const seen = time(result.firstSeenAt)
  return seen == null ? null : { at: new Date(seen), kind: "firstSeen" }
}

export function longDate(at: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium" }).format(at)
}

export type SortKey = "score" | "pay" | "date"
export type Sort = { key: SortKey; dir: "asc" | "desc" }

/** The value a column sorts by; null sorts last in either direction. */
function sortValue(result: SearchResultView, key: SortKey, payCurrency: string): number | null {
  switch (key) {
    case "score":
      // an evaluated row by its evaluation, one not evaluated yet by the lab's score
      return result.score ?? result.labScore
    case "pay":
      return monthlyPay(result, payCurrency)
    case "date":
      return addedOf(result)?.at.getTime() ?? null
  }
}

/**
 * The rows in the order of `sort` (stable), or as they came when there is none. Pay sorts in
 * `payCurrency` a month (monthlyPay); the rest goes after it.
 */
export function sortRows(
  rows: SearchResultView[],
  sort: Sort | null,
  payCurrency: string
): SearchResultView[] {
  if (!sort) return rows
  const sign = sort.dir === "asc" ? 1 : -1
  return rows
    .map((row, index) => ({ row, index, value: sortValue(row, sort.key, payCurrency) }))
    .sort((a, b) => {
      if (a.value == null || b.value == null) {
        return a.value == null && b.value == null ? a.index - b.index : a.value == null ? 1 : -1
      }
      return sign * (a.value - b.value) || a.index - b.index
    })
    .map(({ row }) => row)
}
