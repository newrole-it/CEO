import Link from "next/link"
import { SiteFrame } from "src/app/components/site/SiteFrame"
import { copy } from "src/app/i18n/copy"
import { privacyCopy } from "src/app/i18n/copy-privacy"
import { getLocale } from "src/app/i18n/server"
import { invoke } from "src/app/rpc"
import getCurrentUser from "src/app/users/queries/getCurrentUser"
import { jobSearchConfig } from "src/server/job-search/client"
import { llmProvider } from "src/server/llm/client"
import { AUTO_EVALUATE_GOOD, AUTO_EVALUATE_TRIED } from "src/server/offer-search/listing-evaluate"
import { operator } from "src/server/operator"
import { controlParagraphs, llmParagraphs, serviceHost, servicePrivacy } from "./service"

export async function generateMetadata() {
  return { title: copy(await getLocale()).privacy }
}

export default async function PrivacyPage() {
  const locale = await getLocale()
  const user = await invoke(getCurrentUser, null)
  const t = copy(locale)
  const page = privacyCopy[locale]
  // Set on a service run for others: say what is true of this deployment, not of a local install.
  const who = operator()
  const noModel = who != null && llmProvider() === "none"
  // the jobs lab's switch: without it nothing goes to a job index, and the page says nothing of one
  const jobSearch = jobSearchConfig() !== null
  return (
    <SiteFrame user={user} locale={locale} width="narrow">
      <article className="prose">
        <p className="draft-banner">{t.draft}</p>
        <p className="eyebrow">{t.privacy}</p>
        <h1>{t.privacy}</h1>
        <p className="lede">{page.promise}</p>
        {who
          ? servicePrivacy(locale, who).map((section) => (
              <section key={section.title}>
                <h2>{section.title}</h2>
                {section.lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </section>
            ))
          : null}
        <h2>{page.storeTitle}</h2>
        <ul>
          {page.store.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <h2>{page.whoTitle}</h2>
        <h3>{page.hostTitle}</h3>
        <p>{who ? serviceHost(locale, who) : page.host}</p>
        <h3>{page.emailTitle}</h3>
        <p>{page.email}</p>
        <h3>{page.llmTitle}</h3>
        {llmParagraphs(locale, {
          noModel,
          jobSearch,
          read: AUTO_EVALUATE_TRIED,
          evaluated: AUTO_EVALUATE_GOOD,
        }).map((line) => (
          <p key={line}>{line}</p>
        ))}
        <h3>{page.linkedinTitle}</h3>
        <p>{page.linkedin}</p>
        <h3>{page.gmailTitle}</h3>
        <p>{page.gmail}</p>
        <h2>{page.controlTitle}</h2>
        {controlParagraphs(locale, { jobSearch }).map((line) => (
          <p key={line}>{line}</p>
        ))}
        <p>
          <Link className="text-link" href="/settings">
            {page.settings}
          </Link>
        </p>
      </article>
    </SiteFrame>
  )
}
