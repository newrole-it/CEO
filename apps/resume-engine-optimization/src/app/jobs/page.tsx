import { notFound, redirect } from "next/navigation"
import { Banner } from "@newrole/ui/primitives"
import { invoke } from "src/app/rpc"
import { SiteFrame } from "src/app/components/site/SiteFrame"
import { translator } from "src/app/i18n/copy"
import { getLocale } from "src/app/i18n/server"
import getCurrentUser from "src/app/users/queries/getCurrentUser"
import { jobSearchConfig } from "src/server/job-search/client"
import getListing from "./queries/getListing"
import { listingErrorKey } from "./listing-state"
import { ListingScreen } from "./ListingScreen"

export const dynamic = "force-dynamic"

export async function generateMetadata() {
  const t = translator(await getLocale())
  return { title: t("jobs.title") }
}

/**
 * "Znajdź pracę": a listing of the jobs lab's offers that fit the person's filters (the last ones
 * they used, else proposed from the profile), best fit first, there when the page renders; the
 * top of it evaluated against the CV in the background (src/server/offer-search/listing.ts and
 * listing-evaluate.ts). Without the jobs lab (JOB_SEARCH_URL and JOB_SEARCH_TOKEN) the page does
 * not exist.
 */
export default async function JobsPage() {
  if (!jobSearchConfig()) notFound()
  const [locale, user] = await Promise.all([getLocale(), invoke(getCurrentUser, null)])
  if (!user) redirect(`/login?returnTo=${encodeURIComponent("/jobs")}`)
  const view = await invoke(getListing, null)
  const t = translator(locale)
  return (
    <SiteFrame user={user} locale={locale} width="wide">
      {"code" in view ? (
        <Banner tone="danger" role="alert">
          <p>{t(listingErrorKey(view.code))}</p>
        </Banner>
      ) : (
        <ListingScreen initial={view} />
      )}
    </SiteFrame>
  )
}
