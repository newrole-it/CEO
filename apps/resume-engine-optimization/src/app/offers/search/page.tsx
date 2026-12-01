import { redirect } from "next/navigation"
import { jobSearchConfig } from "src/server/job-search/client"
import { toApplyPath } from "src/shared/applications"

export const dynamic = "force-dynamic"

/**
 * The earlier "Znajdź oferty" address. Its search is now "Znajdź pracę" (/jobs); without the jobs
 * lab (JOB_SEARCH_URL and JOB_SEARCH_TOKEN) there is no search, and Applications → "Do wysłania"
 * is where offers are added by hand.
 */
export default function OfferSearchPage() {
  redirect(jobSearchConfig() ? "/jobs" : toApplyPath(null))
}
