import { notFound, redirect } from "next/navigation"
import { invoke } from "src/app/rpc"
import { SiteFrame } from "src/app/components/site/SiteFrame"
import { translator } from "src/app/i18n/copy"
import { getLocale } from "src/app/i18n/server"
import getCurrentUser from "src/app/users/queries/getCurrentUser"
import { jobSearchConfig } from "src/server/job-search/client"
import { EVALUATION_LIMIT, LAB_TIMEOUT_MS, READ_LIMIT } from "src/server/offer-search/run"
import getOfferSearch from "./queries/getOfferSearch"
import { JobSearchScreen } from "./JobSearchScreen"

export const dynamic = "force-dynamic"

export async function generateMetadata() {
  const t = translator(await getLocale())
  return { title: t("jobs.title") }
}

/**
 * "Znajdź pracę": filters proposed from the profile (or the last search's), a search of the jobs
 * lab's offer index in the background, each posting checked live and evaluated, and the results
 * in one table to add to Offers or dismiss (src/server/offer-search). Without the jobs lab
 * (JOB_SEARCH_URL and JOB_SEARCH_TOKEN) the page does not exist.
 */
export default async function JobsPage() {
  if (!jobSearchConfig()) notFound()
  const [locale, user] = await Promise.all([getLocale(), invoke(getCurrentUser, null)])
  if (!user) redirect(`/login?returnTo=${encodeURIComponent("/jobs")}`)
  const view = await invoke(getOfferSearch, null)
  return (
    <SiteFrame user={user} locale={locale} width="wide">
      <JobSearchScreen
        initial={view}
        limits={{
          read: READ_LIMIT,
          evaluation: EVALUATION_LIMIT,
          labMinutes: Math.round(LAB_TIMEOUT_MS / 60_000),
        }}
      />
    </SiteFrame>
  )
}
