import { intlLocale } from "@newrole/ui/i18n"
import { numberFormat, type Locale, type T } from "src/app/i18n/copy"
import type { SearchResultView } from "src/server/offer-search/service"

/** How a listed offer's row reads its pay and dates. */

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
export function payText(
  result: Pick<SearchResultView, "salaryMin" | "salaryMax" | "salaryCurrency">,
  t: T,
  locale: Locale
): string | null {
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

const time = (value: Date | string | null): number | null => {
  if (value == null) return null
  const at = new Date(value).getTime()
  return Number.isFinite(at) ? at : null
}

/** The date the "Opublikowano" column shows: the posting's own, else when the jobs lab first saw it. */
export function addedOf(result: {
  publishedAt: Date | string | null
  firstSeenAt: Date | string | null
}): { at: Date; kind: "published" | "firstSeen" } | null {
  const published = time(result.publishedAt)
  if (published != null) return { at: new Date(published), kind: "published" }
  const seen = time(result.firstSeenAt)
  return seen == null ? null : { at: new Date(seen), kind: "firstSeen" }
}

export function longDate(at: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium" }).format(at)
}
