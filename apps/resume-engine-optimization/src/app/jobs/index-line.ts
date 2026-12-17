import { relativeTime } from "@newrole/ui/time"
import { numberFormat, pluralKind, type Locale, type T } from "src/app/i18n/copy"
import type { LabStatus } from "src/server/job-search/client"
import { longDate } from "./results"

/** Below this many active offers the index is still filling up */
export const SMALL_INDEX = 1000
const DAY = 86_400_000

/** The index line: each figure one phrase of its own, like the counts ("12 345 aktywnych ofert w indeksie"). */
export function indexItems(
  index: LabStatus,
  t: T,
  locale: Locale
): { key: string; text: string }[] {
  const nf = numberFormat(locale)
  const at = index.lastCrawlAt ? new Date(index.lastCrawlAt) : null
  const known = at != null && Number.isFinite(at.getTime())
  // past a month "> 30 dni" says little: the date instead
  const when = !known
    ? ""
    : Date.now() - at.getTime() > 30 * DAY
      ? longDate(at, locale)
      : (relativeTime(at, t) ?? "")
  return [
    {
      key: "offers",
      text: t(`jobs.index.offers.${pluralKind(index.activeOffers, locale)}`, {
        n: nf.format(index.activeOffers),
      }),
    },
    {
      key: "companies",
      text: t(`jobs.index.companies.${pluralKind(index.companies, locale)}`, {
        n: nf.format(index.companies),
      }),
    },
    {
      key: "refreshed",
      text: known ? t("jobs.index.refreshed", { when }) : t("jobs.index.never"),
    },
  ]
}
